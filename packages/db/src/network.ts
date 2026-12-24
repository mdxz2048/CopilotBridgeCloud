import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, inArray, isNull, ne, notInArray, or, sql } from 'drizzle-orm';
import type { db } from './index.js';
import { devices, users, networkEnrollments as tickets, networkBindings as bindings, networkRevocations as jobs } from './schema.js';

type Database = typeof db;
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Identity = { userId: string; deviceId: string; authVersion: number };
const digest = (s: string) => createHash('sha256').update(s).digest('base64url');

async function lockDevice(tx: Tx, identity: Identity) {
  const [row] = await tx.select({key: devices.publicKeyJwk}).from(devices)
    .innerJoin(users, eq(users.id, devices.userId))
    .where(and(eq(devices.id, identity.deviceId), eq(devices.userId, identity.userId),
      eq(devices.authVersion, identity.authVersion), eq(devices.status,'ACTIVE'), eq(devices.networkEnabled,true),
      eq(users.status,'ACTIVE')))
    .for('update', {of: devices});
  if (!row?.key) throw new Error('NETWORK_DEVICE_UNAVAILABLE');
  const {crv,kty,x,y} = row.key;
  return digest(JSON.stringify({crv,kty,x,y}));
}

// Call only with the internal device row from an authenticated DPoP request.
export function beginNetworkEnrollment(database: Database, identity: Identity) {
  return database.transaction(async tx => {
    const keyFingerprint=await lockDevice(tx, identity);
    const [binding] = await tx.insert(bindings).values({
      deviceId:identity.deviceId, authVersion:identity.authVersion, keyFingerprint,
    }).onConflictDoNothing().returning();
    if (!binding) throw new Error('NETWORK_BINDING_EXISTS');
    const challenge=randomBytes(32).toString('base64url');
    const [ticket]=await tx.insert(tickets).values({
      bindingId:binding.id, challengeHash:digest(challenge), expiresAt:sql`now() + interval '3 minutes'`,
    }).returning();
    return {bindingId:binding.id, challenge, expiresAt:ticket.expiresAt};
  });
}

// The broker supplies an opaque controller key ID, never the pre-auth secret.
export async function recordNetworkGrant(database: Database | Tx,bindingId: string,controllerKeyId: string) {
  if (!controllerKeyId.trim()) throw new Error('NETWORK_BAD_GRANT');
  const [ticket]=await database.update(tickets).set({controllerKeyId}).where(and(
    eq(tickets.bindingId,bindingId), isNull(tickets.controllerKeyId), isNull(tickets.consumedAt),
    gt(tickets.expiresAt,sql`clock_timestamp()`),
    sql`exists (select 1 from network_bindings where id = ${bindingId} and status='ENROLLING')`,
  )).returning({id:tickets.id});
  if (!ticket) throw new Error('NETWORK_BAD_GRANT');
}

// observed must be constructed by the trusted gateway and controller lookup,
// never by spreading a desktop request body.
export function confirmNetworkEnrollment(database: Database, identity: Identity, bindingId: string,
  challenge: string, observed: { stableNodeId: string; controllerKeyId: string }) {
  return database.transaction(async tx=>{
    const fingerprint=await lockDevice(tx,identity);
    const [binding]=await tx.update(bindings).set({stableNodeId:observed.stableNodeId,status:'BOUND',updatedAt:sql`now()`})
      .where(and(eq(bindings.id,bindingId),eq(bindings.deviceId,identity.deviceId),
        eq(bindings.keyFingerprint,fingerprint),eq(bindings.authVersion,identity.authVersion),
        eq(bindings.status,'ENROLLING'))).returning();
    if (!binding) throw new Error('NETWORK_BINDING_INVALID');
    const [ticket]=await tx.update(tickets).set({consumedAt:sql`clock_timestamp()`}).where(and(
      eq(tickets.bindingId,bindingId),eq(tickets.challengeHash,digest(challenge)),isNull(tickets.consumedAt),
      eq(tickets.controllerKeyId,observed.controllerKeyId),gt(tickets.expiresAt,sql`clock_timestamp()`),
    )).returning({id:tickets.id});
    if (!ticket) throw new Error('NETWORK_CHALLENGE_INVALID');
    return binding.id;
  });
}

export async function queueNetworkRevocation(tx: Tx, deviceId: string) {
  const [binding]=await tx.update(bindings).set({status:'REVOKING',updatedAt:sql`now()`})
    .where(and(eq(bindings.deviceId,deviceId),inArray(bindings.status,['BOUND','ENROLLING'])))
    .returning({id:bindings.id});
  if (binding) await tx.insert(jobs).values({bindingId:binding.id}).onConflictDoNothing();
}

// Safe for concurrent sweepers. Revocation remains pending until the controller
// confirms that the key and any node created with it are no longer usable.
export async function expireNetworkEnrollments(database: Database) {
  return database.transaction(async tx=>{
    const expired=await tx.select({deviceId:bindings.deviceId}).from(bindings)
      .innerJoin(tickets,eq(tickets.bindingId,bindings.id))
      .where(and(eq(bindings.status,'ENROLLING'),isNull(tickets.consumedAt),
        sql`${tickets.expiresAt} <= now()`))
      .orderBy(tickets.expiresAt).limit(100).for('update',{of:bindings,skipLocked:true});
    for (const row of expired) await queueNetworkRevocation(tx,row.deviceId);
    return expired.length;
  });
}

export async function queueInactiveNetworkBindings(database: Database, pilotUsers: string[] | null) {
  return database.transaction(async tx => {
    const invalid = await tx.select({ deviceId: bindings.deviceId }).from(bindings)
      .innerJoin(devices, eq(bindings.deviceId, devices.id)).innerJoin(users, eq(devices.userId, users.id))
      .where(and(inArray(bindings.status, ['BOUND', 'ENROLLING']), or(
        ne(devices.status, 'ACTIVE'), eq(devices.networkEnabled, false), ne(users.status, 'ACTIVE'),
        ne(bindings.authVersion, devices.authVersion),
        ...(pilotUsers === null ? [] : [pilotUsers.length ? notInArray(users.id, pilotUsers) : sql`true`]),
      )))
      .orderBy(bindings.updatedAt).limit(100).for('update', { of: bindings, skipLocked: true });
    for (const row of invalid) await queueNetworkRevocation(tx, row.deviceId);
  });
}

export async function finishNetworkRevocation(database: Database,bindingId: string) {
  return database.transaction(async tx=>{
    const [binding]=await tx.update(bindings).set({status:'REVOKED',updatedAt:sql`now()`})
      .where(and(eq(bindings.id,bindingId),eq(bindings.status,'REVOKING'))).returning({id:bindings.id});
    if (!binding) return false;
    const [job]=await tx.update(jobs).set({completedAt:sql`now()`}).where(and(
      eq(jobs.bindingId,bindingId),isNull(jobs.completedAt))).returning({id:jobs.id});
    if (!job) throw new Error('NETWORK_JOB_MISSING');
    return true;
  });
}
