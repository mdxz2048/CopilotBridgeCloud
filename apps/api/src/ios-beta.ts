import { createHash, randomUUID } from 'node:crypto';
import { db, iosEvents, iosApplications as applications, iosArtifacts as artifacts, users } from '@bridge/db';
import { and, arrayContains, desc, eq, gt, getTableColumns, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actor, admin, ApiError, audit } from './core.js';
import { config } from './config.js';
import { decryptSecret, encryptSecret } from './security.js';

const udid = z.string().regex(/^(?:[a-f0-9]{8}-[a-f0-9]{16}|[a-f0-9]{40})$/i).toUpperCase();
const team = z.string().regex(/^[A-Z0-9]{10}$/);
const hashDevice = (value: string) => createHash('sha256').update(value).digest('hex');
const release = z.object({
  team, bundle: z.string().regex(/^com\.copilotbridge\.remote(?:\.[A-Za-z0-9-]+)?$/),
  version: z.string().regex(/^\d+\.\d+\.\d+$/), build: z.int().positive(),
  devices: z.array(udid).min(1).max(100), expiresAt: z.iso.datetime(),
  ipa: z.base64().min(4).max(24 * 1024 * 1024),
});

export function registerIosBeta(app: FastifyInstance) {
  const event = z.object({
    id:z.uuid(), trace:z.uuid(), owner:z.uuid(), application:z.uuid().optional(),
    at:z.iso.datetime(), version:z.string().regex(/^(?:dev|[0-9.]{1,24})$/),
    operation:z.enum(['scan','apply','check','usb','pair','wireless','update','auto','forget','wait','scheduled']),
    step:z.enum(['operation','ios.list','ios.pair','ios.install','roamrunctl.pair','roamrunctl.install',
      'roamrunctl.devices','application','eligibility','download','verify']),
    result:z.enum(['start','ok','error','pending','signing','ready','revoked']),
    detail:z.string().regex(/^(?:[A-Z_]{1,48}|EXIT_-?\d{1,12}|\d+\.\d+\.\d+)?$/).max(64),
  });
  app.post('/api/v1/ios/logs', async req => {
    const {user,device} = await actor(req,true);
    const {events} = z.object({events:z.array(event).min(1).max(80)}).parse(req.body);
    if (events.some(e=>e.owner!==user.id)) throw new ApiError(403,'ACCOUNT_MISMATCH');
    const ids = [...new Set(events.flatMap(e=>e.application?[e.application]:[]))];
    const own = ids.length ? await db.select({id:applications.id}).from(applications)
      .where(and(eq(applications.userId,user.id),inArray(applications.id,ids))) : [];
    const valid = new Set(own.map(a=>a.id));
    await db.insert(iosEvents).values(events.map(({owner,at,application,...data})=>({
      ...data,userId:owner,desktopId:device?.id,at:new Date(at),
      application:application && valid.has(application)?application:null,
    }))).onConflictDoNothing();
    return {ok:true};
  });

  app.get('/api/v1/admin/ios/logs', async (req,reply) => {
    await admin(req);
    reply.header('Cache-Control','no-store');
    const {before,email} = z.object({before:z.uuid().optional(),email:z.string().max(320).default('')}).parse(req.query);
    const cursor = before ? sql`(${iosEvents.createdAt},${iosEvents.id}) < (select created_at,id from ios_events where id=${before})` : undefined;
    const rows = await db.select({...getTableColumns(iosEvents),email:users.email})
      .from(iosEvents).innerJoin(users,eq(users.id,iosEvents.userId))
      .where(and(cursor,sql`strpos(lower(${users.email}),lower(${email})) > 0`))
      .orderBy(desc(iosEvents.createdAt),desc(iosEvents.id)).limit(101);
    const data=rows.slice(0,100).sort((a,b)=>b.createdAt.getTime()-a.createdAt.getTime()||b.at.getTime()-a.at.getTime());
    return {data,next:rows.length>100?rows[99]!.id:null};
  });

  app.post('/api/v1/ios/apply', async req => {
    const {user} = await actor(req, true);
    const device = z.object({udid}).parse(req.body).udid;
    const deviceHash = hashDevice(device);
    await db.insert(applications).values({
      userId: user.id, deviceHash, encryptedUdid: encryptSecret(device),
      team: config.IOS_BETA_TEAM_ID || null,
    }).onConflictDoNothing();
    const [row] = await db.select({id: applications.id}).from(applications)
      .where(and(eq(applications.userId, user.id), eq(applications.deviceHash, deviceHash)));
    return {id: row!.id};
  });

  app.post('/api/v1/ios/lookup', async (req, reply) => {
    const {user} = await actor(req, true);
    const {deviceHash} = z.object({deviceHash: z.string().regex(/^[a-f0-9]{64}$/)}).parse(req.body);
    reply.header('Cache-Control', 'private, no-store');
    const [row] = await db.select({id: applications.id}).from(applications)
      .where(and(eq(applications.userId, user.id), eq(applications.deviceHash, deviceHash)));
    return {id: row?.id ?? null};
  });

  app.post('/api/v1/ios/release', async (req, reply) => {
    const {user} = await actor(req, true);
    const {id, download} = z.object({id: z.uuid(), download: z.boolean()}).parse(req.body);
    reply.header('Cache-Control', 'private, no-store');
    const [row] = await db.select().from(applications)
      .where(and(eq(applications.id, id), eq(applications.userId, user.id)));
    if (!row || row.revoked) return {state: 'revoked'};
    if (!row.team) return {state: 'pending'};
    const {ipa, deviceHashes, ...metadata} = getTableColumns(artifacts);
    const [match] = await db.select(download ? {...metadata, ipa} : metadata).from(artifacts)
      .where(and(eq(artifacts.team, row.team), arrayContains(deviceHashes, [row.deviceHash]),
        gt(artifacts.expiresAt, new Date())))
      .orderBy(desc(artifacts.build), desc(artifacts.expiresAt), desc(artifacts.createdAt)).limit(1);
    return match ? {state: 'ready', release: match} : {state: 'signing'};
  });

  app.get('/api/v1/admin/ios/applications', async (req, reply) => {
    await admin(req);
    reply.header('Cache-Control', 'private, no-store');
    const summary = (req.query as {summary?:string}).summary === '1';
    const rows = await db.select({id: applications.id, email: users.email, team: applications.team, deviceHash: applications.deviceHash,
      revoked: applications.revoked, encryptedUdid: applications.encryptedUdid})
      .from(applications).innerJoin(users, eq(users.id, applications.userId));
    if (!summary) return rows.map(({encryptedUdid, deviceHash, ...row}) => ({...row, udid: decryptSecret(encryptedUdid)}));
    const packages = await db.select({team:artifacts.team,version:artifacts.version,build:artifacts.build,
      devices:artifacts.deviceHashes,expiresAt:artifacts.expiresAt}).from(artifacts)
      .where(gt(artifacts.expiresAt,new Date()))
      .orderBy(desc(artifacts.build),desc(artifacts.expiresAt),desc(artifacts.createdAt));
    return rows.map(({encryptedUdid,deviceHash,...row})=>{
      const matches = packages.filter(pkg=>pkg.devices.includes(deviceHash));
      const current = matches.find(pkg=>pkg.team===row.team);
      return {...row,suffix:decryptSecret(encryptedUdid).slice(-6),teams:[...new Set(matches.map(pkg=>pkg.team))],
        version:current?.version,build:current?.build,expiresAt:current?.expiresAt};
    });
  });

  app.post('/api/v1/admin/ios/decision', async req => {
    const {user} = await admin(req);
    const decision = z.object({id: z.uuid(), team: team.nullable()}).parse(req.body);
    const [row] = await db.update(applications).set(decision.team
      ? {team: decision.team, revoked: false} : {revoked: true})
      .where(eq(applications.id, decision.id)).returning({id: applications.id,userId:applications.userId});
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    await db.insert(iosEvents).values({userId:row.userId,application:row.id,trace:randomUUID(),at:new Date(),
      operation:'decision',step:decision.team?'approve':'revoke',result:'ok',detail:decision.team??'',version:'Cloud'});
    await audit(user.id, decision.team ? 'ios.approve' : 'ios.revoke', 'ios_application', row.id, {team: decision.team});
    return row;
  });

  app.post('/api/v1/admin/ios/sign-log', async req=>{
    const {user}=await admin(req);
    const value=z.object({trace:z.uuid(),result:z.enum(['start','ok','error']),detail:z.string().regex(/^[A-Za-z0-9_-]{0,48}$/)}).parse(req.body);
    await db.insert(iosEvents).values({...value,userId:user.id,at:new Date(),operation:'sign',step:'operation',version:'Mac'});
    return {ok:true};
  });

  app.post('/api/v1/admin/ios/publish', {bodyLimit:25*1024*1024}, async req => {
    const {user} = await admin(req);
    const {devices, expiresAt, ...data} = release.parse(req.body);
    const bytes = Buffer.from(data.ipa, 'base64');
    if (Date.parse(expiresAt) <= Date.now() || bytes.length < 4 || bytes.readUInt32BE(0) !== 0x504b0304)
      throw new ApiError(400, 'INVALID_IOS_ARTIFACT');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    await db.insert(artifacts).values({...data, sha256, expiresAt: new Date(expiresAt),
      deviceHashes: devices.map(hashDevice)}).onConflictDoNothing();
    await db.insert(iosEvents).values({userId:user.id,trace:randomUUID(),at:new Date(),operation:'publish',
      step:'operation',result:'ok',detail:data.team,version:data.version});
    await audit(user.id, 'ios.publish', 'ios_artifact', sha256, {team: data.team, build: data.build});
    return {sha256};
  });
}
