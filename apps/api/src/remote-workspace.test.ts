import {createHash, generateKeyPairSync, randomUUID} from 'node:crypto';
import {readdir, readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import cookie from '@fastify/cookie';
import {eq} from 'drizzle-orm';
import {drizzle} from 'drizzle-orm/pglite';
import Fastify, {type FastifyInstance} from 'fastify';
import {SignJWT} from 'jose';
import {afterAll, beforeAll, expect, test, vi} from 'vitest';

const postgres = new PGlite();
vi.mock('@bridge/db', async importOriginal => ({
  ...await importOriginal<typeof import('@bridge/db')>(), db: drizzle(postgres),
}));

const origin = 'https://remote.example.test';
const base = '/api/v1/remote';
const pair = generateKeyPairSync('ec', {namedCurve: 'prime256v1'});
const jwk = pair.publicKey.export({format: 'jwk'}) as {kty: 'EC'; crv: 'P-256'; x: string; y: string};
const digest = (value: string) => createHash('sha256').update(value).digest('base64url');
let app: FastifyInstance;
let desktops: {token: string; device: string}[];

beforeAll(async () => {
  Object.assign(process.env, {DATABASE_URL: 'postgres://localhost/bridge_remote_test',
    PUBLIC_BASE_URL: origin, ACCESS_SECRET: 'a'.repeat(64), REFRESH_TOKEN_PEPPER: 'b'.repeat(64),
    PROVIDER_MASTER_KEY: 'c'.repeat(64), STAGED_EMAIL_REGISTRATION_ENABLED: 'false'});
  const migrationDirectory = new URL('../../../packages/db/migrations/', import.meta.url);
  for (const file of (await readdir(migrationDirectory)).filter(file => file.endsWith('.sql')).sort()) {
    await postgres.exec(await readFile(new URL(file, migrationDirectory), 'utf8'));
  }
  const {db, devices, users} = await import('@bridge/db');
  const {issueAccess} = await import('./security.js');
  desktops = await Promise.all(['Fixture PC', 'Other PC'].map(async (deviceName, index) => {
    const [user] = await db.insert(users).values({email: `user-${index}@example.test`, passwordHash: 'fixture'}).returning();
    const [device] = await db.insert(devices).values({userId: user.id, deviceId: randomUUID(), deviceName,
      platform: 'windows', appVersion: '0.3.36', publicKeyJwk: jwk}).returning();
    return {token: await issueAccess(user.id, device.id, 'USER', device.authVersion), device: device.deviceId};
  }));
  const [owner] = await db.select().from(users).where(eq(users.email, 'user-0@example.test'));
  const [second] = await db.insert(devices).values({userId: owner.id, deviceId: randomUUID(), deviceName: 'Laptop',
    platform: 'windows', appVersion: '0.3.42', publicKeyJwk: jwk}).returning();
  desktops.push({token: await issueAccess(owner.id, second.id, 'USER', second.authVersion), device: second.deviceId});
  const {captureDeviceBody} = await import('./device-proof.js');
  const {ApiError} = await import('./errors.js');
  const {registerRemoteWorkspace} = await import('./remote-workspace.js');
  app = Fastify();
  captureDeviceBody(app);
  await app.register(cookie);
  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof ApiError) return reply.status(error.status).send({code: error.code});
    return reply.send(error);
  });
  registerRemoteWorkspace(app);
  await app.ready();
}, 30_000);

afterAll(async () => {
  await app?.close();
  await postgres.close();
});

async function signed(path: string, data: object, index = 0) {
  const pathName = base + '/desktop' + path;
  const desktop = desktops[index];
  const payload = JSON.stringify(data);
  const proof = await new SignJWT({htm: 'POST', htu: 'http://localhost' + pathName,
    iat: Math.floor(Date.now() / 1000), jti: randomUUID(), ath: digest(desktop.token), bth: digest(payload)})
    .setProtectedHeader({typ: 'dpop+jwt', alg: 'ES256', jwk}).sign(pair.privateKey);
  return app.inject({method: 'POST', url: pathName, headers: {host: 'localhost:80', authorization: 'Bearer ' + desktop.token,
    'x-device-id': desktop.device, dpop: proof, 'content-type': 'application/json'}, payload});
}

function browser(path: string, session = '', payload?: object, from = origin) {
  return app.inject({method: payload ? 'POST' : 'GET', url: base + path,
    headers: {cookie: session, origin: from}, payload});
}

const poll = {projects: [{id: randomUUID(), name: 'Bridge project'}], online: true, ready: true, includeAccounts: true};

test('requires the desktop owner and original browser, relays an allowed project, and revokes the 7-day session', async () => {
  const started = await signed('/pair', {});
  expect(started.statusCode, started.body).toBe(200);
  const code = new URLSearchParams(new URL(started.json().url).hash.slice(1)).get('pair');
  expect((await browser('/pair/claim', '', {code}, 'https://other.example')).statusCode).toBe(403);
  const scan = await browser('/pair/claim', '', {code});
  expect(scan.statusCode, scan.body).toBe(200);
  expect((await browser('/pair/claim', '', {code})).statusCode).toBe(410);
  const pending = scan.cookies.find(item => item.name === 'bridge_remote_pairing')!;
  expect(pending).toMatchObject({httpOnly: true, secure: true});
  const pairCookie = `${pending.name}=${pending.value}`;
  expect((await browser('/workspace', pairCookie)).statusCode).toBe(401);
  expect((await browser('/pair/status', pairCookie, {})).json().state).toBe('WAITING');
  const pendingDesktop = await signed('/poll', poll);
  expect(pendingDesktop.statusCode, pendingDesktop.body).toBe(200);
  const [request] = pendingDesktop.json().requests;
  expect(request.comparison).toBe(scan.json().comparison);
  expect((await signed('/pair/' + request.id, {approve: true}, 1)).statusCode).toBe(410);
  expect((await signed('/pair/' + request.id, {approve: true})).statusCode).toBe(200);
  expect((await browser('/pair/status', '', {})).json().state).toBe('EXPIRED');
  const done = await browser('/pair/status', pairCookie, {});
  const granted = done.cookies.find(item => item.name === 'bridge_remote_session')!;
  expect(granted).toMatchObject({httpOnly: true, secure: true, path: base});
  const sevenDays = 7 * 24 * 60 * 60 * 1000;
  expect(Math.abs(new Date(done.json().expiresAt).getTime() - Date.now() - sevenDays)).toBeLessThan(4000);
  expect((await browser('/pair/status', pairCookie, {})).json().state).toBe('EXPIRED');
  const session = `${granted.name}=${granted.value}`;
  const workspace = await browser('/workspace', session);
  expect(workspace.json()).toMatchObject({device: 'Fixture PC', projects: poll.projects});
  expect((await browser('/workspace/command', session, {kind: 'threads', projectId: randomUUID()})).statusCode).toBe(404);

  const queued = browser('/workspace/command', session, {kind: 'threads', projectId: poll.projects[0].id});
  let dispatched;
  await vi.waitFor(async () => {
    [dispatched] = (await signed('/poll', poll)).json().commands;
    expect(dispatched).toBeDefined();
  });
  expect((await signed('/result/' + dispatched!.id, {ok: true, data: ['fixture']}, 1)).statusCode).toBe(200);
  expect((await signed('/result/' + dispatched!.id, {ok: true, data: ['owned']})).statusCode).toBe(200);
  expect((await queued).json()).toEqual({data: ['owned']});

  const upload = {kind:'upload', projectId:poll.projects[0].id, uploadId:randomUUID(),
    offset:0, size:3, data:'YWJj', name:'示例.pdf'};
  expect((await browser('/workspace/command', session, upload)).statusCode).toBe(409);
  const capable = {...poll, files:true};
  await signed('/poll', capable);
  expect((await browser('/workspace', session)).json().files).toBe(true);
  expect((await browser('/workspace/command', session, {...upload,projectId:randomUUID()})).statusCode).toBe(404);
  const transfer = browser('/workspace/command',session,upload);
  let chunk;
  await vi.waitFor(async () => {
    [chunk] = (await signed('/poll',capable)).json().commands;
    expect(chunk).toMatchObject(upload);
  });
  await signed('/result/'+chunk!.id,{ok:true,data:{offset:3}});
  expect((await transfer).json()).toEqual({data:{offset:3}});

  const sleeping = {...poll, ready: false, projects: []};
  await signed('/poll', sleeping);
  expect((await browser('/workspace', session)).json()).toMatchObject({online: true, ready: false, launch: null});
  expect((await browser('/workspace/command', session, {kind: 'launch'})).statusCode).toBe(409);
  const launchable = {...sleeping, launch: 'available'};
  await signed('/poll', launchable);
  expect((await browser('/workspace', session)).json()).toMatchObject({launch: 'available'});
  expect((await browser('/workspace/command', '', {kind: 'launch'})).statusCode).toBe(401);
  expect((await browser('/workspace/command', session, {kind: 'launch'}, 'https://other.example')).statusCode).toBe(403);
  const start = browser('/workspace/command', session, {kind: 'launch'});
  let launch;
  await vi.waitFor(async () => {
    [launch] = (await signed('/poll', launchable)).json().commands;
    expect(launch).toEqual({id: expect.any(String), kind: 'launch'});
  });
  await signed('/result/' + launch!.id, {ok: true, data: {starting: true}});
  expect((await start).json()).toEqual({data: {starting: true}});
  await signed('/poll', {...launchable, launch: 'starting'});
  expect((await browser('/workspace/command', session, {kind: 'launch'})).json()).toEqual({data: {starting: true}});
  await signed('/poll', {...launchable, online: false});
  expect((await browser('/workspace/command', session, {kind: 'launch'})).statusCode).toBe(409);

  const [authorization] = (await signed('/poll', poll)).json().sessions;
  expect((await signed('/revoke', {sessionId: authorization.id})).statusCode).toBe(200);
  expect((await browser('/workspace', session)).statusCode).toBe(401);
}, 15_000);


async function authorize(index: number, existing = '') {
  const url = (await signed('/pair', {}, index)).json().url;
  const code = new URLSearchParams(new URL(url).hash.slice(1)).get('pair');
  const claim = await browser('/pair/claim', existing, {code});
  const cookie = claim.cookies.find(item => item.name === 'bridge_remote_pairing')!;
  const [pending] = (await signed('/poll', poll, index)).json().requests;
  await signed('/pair/' + pending.id, {approve: true}, index);
  const response = await browser('/pair/status', existing + '; ' + cookie.name + '=' + cookie.value, {});
  return 'bridge_remote_session=' + response.cookies.find(item => item.name === 'bridge_remote_session')!.value;
}

test('a browser switches approved hosts without merging accounts or routing by project alone', async () => {
  const first = await authorize(0);
  const both = await authorize(2, first);
  const {terminals} = (await browser('/workspace', both)).json();
  expect(terminals.map((item: {device: string}) => item.device)).toEqual(['Laptop', 'Fixture PC']);
  const path = '/workspace/command?terminalId=' + terminals[0].terminalId;
  const command = {kind: 'threads', projectId: poll.projects[0].id};
  expect((await browser(path, first, command)).statusCode).toBe(409);
  expect((await browser('/workspace/command', both, command)).statusCode).toBe(409);
  const queued = browser(path, both, command);
  await vi.waitFor(async () => {
    expect((await signed('/poll', poll)).json().commands).toEqual([]);
    const [job] = (await signed('/poll', poll, 2)).json().commands;
    expect(job).toBeDefined();
    await signed('/result/' + job.id, {ok: true, data: ['Laptop']}, 2);
  });
  expect((await queued).json()).toEqual({data: ['Laptop']});
  await signed('/revoke', {sessionId: terminals[0].terminalId}, 2);
  expect((await browser(path, both, command)).statusCode).toBe(409);
  expect((await browser('/workspace', both)).json().terminals).toEqual([terminals[1]]);
  const other = await authorize(1, both);
  expect((await browser('/workspace', other)).json().terminals).toEqual([expect.objectContaining({device: 'Other PC'})]);
});

test('mobile composer requires desktop support and relays image and reasoning options', async () => {
  const session = await authorize(0);
  const payload = {kind:'send', projectId:poll.projects[0].id, text:'check', model:'demo', effort:'medium',
    image:'data:image/jpeg;base64,YQ=='};
  expect((await browser('/workspace/command',session,payload)).statusCode).toBe(409);
  const updated = {...poll, composer:true};
  await signed('/poll',updated);
  expect((await browser('/workspace',session)).json().composer).toBe(true);
  const pending = browser('/workspace/command',session,payload);
  await vi.waitFor(async () => {
    const [job] = (await signed('/poll',updated)).json().commands;
    expect(job).toMatchObject(payload);
    await signed('/result/' + job.id,{ok:true,data:{id:randomUUID()}});
  });
  expect((await pending).statusCode).toBe(200);
});

test('records only remote status changes and omits project details from diagnostics', async () => {
  const info = vi.spyOn(app.log, 'info');
  try {
    const update = {...poll, stage: 'connected'};
    await signed('/poll', update, 1);
    await signed('/poll', update, 1);
    await signed('/poll', {...update, ready: false, stage: 'waiting_runtime', projects: []}, 1);
    const events = info.mock.calls.filter(call => call[1] === 'remote.desktop.status');
    expect(events).toEqual([
      [{deviceId: expect.any(String), stage: 'connected', ready: true, projectCount: 1}, 'remote.desktop.status'],
      [{deviceId: expect.any(String), stage: 'waiting_runtime', ready: false, projectCount: 0}, 'remote.desktop.status'],
    ]);
  } finally {
    info.mockRestore();
  }
});
