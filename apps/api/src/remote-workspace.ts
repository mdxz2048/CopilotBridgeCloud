import {randomBytes, randomInt, randomUUID} from 'node:crypto';
import {db, devices, remotePairings, remotePushSubscriptions, remoteSessions, users} from '@bridge/db';
import {and, eq, gt, inArray, lte, sql} from 'drizzle-orm';
import type {FastifyInstance, FastifyRequest} from 'fastify';
import {z} from 'zod';
import {config} from './config.js';
import {actor, ApiError, audit} from './core.js';
import {hashRefresh} from './security.js';
import {isAllowedPushEndpoint, sendWebPush, type VapidConfig} from './web-push.js';

const base = '/api/v1/remote';
const origin = new URL(config.PUBLIC_BASE_URL).origin;
const secure = origin.startsWith('https://');
const allowedOrigin = secure || ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname);
const pairingCookie = 'bridge_remote_pairing';
const sessionCookie = 'bridge_remote_session';
const cookie = {path: base, httpOnly: true, secure, sameSite: 'strict' as const};
const pairLifetime = 300;
const sessionLifetime = 7 * 24 * 3600;
const secret = () => randomBytes(32).toString('base64url');
const credential = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const idParams = z.object({id: z.uuid()});
const threadId = z.uuid();
const project = z.object({id: z.uuid(), name: z.string().min(1).max(120)});
const launchState = z.enum(['available', 'starting', 'failed']);
const command = z.discriminatedUnion('kind', [
  z.object({kind: z.literal('launch')}).strict(),
  z.object({kind: z.literal('files'), projectId: z.uuid(), folder: z.string().max(1024)}),
  z.object({kind: z.literal('download'), projectId: z.uuid(), path: z.string().max(1024),
    offset: z.int().nonnegative(), stamp: z.number()}),
  z.object({kind: z.literal('upload'), projectId: z.uuid(), uploadId: z.uuid(), name: z.string().max(160),
    offset: z.int().nonnegative(), size: z.int().positive().max(104857600), data: z.base64().max(699052)}),
  z.object({kind: z.literal('models'), projectId: z.uuid()}),
  z.object({kind: z.literal('threads'), projectId: z.uuid()}),
  z.object({kind: z.literal('read'), projectId: z.uuid(), threadId}),
  z.object({kind: z.literal('send'), projectId: z.uuid(), threadId: threadId.optional(), text: z.string().trim().min(1).max(16000),
    model: z.string().min(1).max(160).optional(), effort: z.string().min(1).max(32).optional(),
    attachment: z.string().max(512).optional(),
    image: z.string().max(480000).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/).optional()}),
  z.object({kind: z.literal('stop'), projectId: z.uuid(), threadId}),
]);
const result = z.discriminatedUnion('ok', [
  z.object({ok: z.literal(true), data: z.unknown()}),
  z.object({ok: z.literal(false), message: z.string().max(240)}),
]);
type Result = z.infer<typeof result>;
type Job = {
  id: string; payload: z.infer<typeof command>; sessionId: string; deviceId: string;
  delivered: boolean; finish: (reply: Result) => void;
};
const connectionStage = z.enum(['launcher_missing', 'waiting_runtime', 'starting', 'launch_failed',
  'syncing', 'projects_failed', 'connected']);
const desktopNotification = z.object({
  id: z.string().min(1).max(120),
  projectName: z.string().min(1).max(120),
  title: z.string().min(1).max(160),
  preview: z.string().max(240).optional(),
  status: z.enum(['completed', 'failed', 'approval']).default('completed'),
});
const pushSubscribeSchema = z.object({
  endpoint: z.string().max(2048).refine(isAllowedPushEndpoint, '无效的推送地址。'),
  keys: z.object({
    p256dh: z.string().regex(/^[A-Za-z0-9_-]{80,100}$/),
    auth: z.string().regex(/^[A-Za-z0-9_-]{20,30}$/),
  }),
});
function vapidConfig(): VapidConfig | null {
  if (!config.WEB_PUSH_PUBLIC_KEY || !config.WEB_PUSH_PRIVATE_KEY) return null;
  const subject = config.WEB_PUSH_SUBJECT
    || (config.SMTP_FROM ? `mailto:${config.SMTP_FROM}` : `mailto:support@${new URL(config.PUBLIC_BASE_URL).hostname}`);
  return {publicKey: config.WEB_PUSH_PUBLIC_KEY, privateKey: config.WEB_PUSH_PRIVATE_KEY, subject};
}
type Host = {files: boolean; stage?: z.infer<typeof connectionStage>; composer: boolean; projects: z.infer<typeof project>[]; until: number; version: number; ready: boolean;
  launch: z.infer<typeof launchState> | null};
const commandWait = 12_000;

function sameOrigin(req: FastifyRequest) {
  if (req.headers.origin !== origin) throw new ApiError(403, 'CSRF_REJECTED');
}

function browserName(req: FastifyRequest) {
  const ua = req.headers['user-agent'] ?? '';
  const system = ua.match(/iPhone|iPad|Android|Windows|Macintosh|Linux/)?.[0] ?? '未知设备';
  const browser = ua.match(/Edg|Firefox|CriOS|Chrome|Safari/)?.[0] ?? '浏览器';
  return `${system} · ${browser}`;
}

function activeSession(where: ReturnType<typeof eq>) {
  return db.select({session: remoteSessions, device: devices})
    .from(remoteSessions)
    .innerJoin(devices, eq(remoteSessions.deviceId, devices.id))
    .innerJoin(users, eq(users.id, devices.userId))
    .where(and(where, eq(users.status, 'ACTIVE'), eq(devices.status, 'ACTIVE'),
      eq(devices.authVersion, remoteSessions.authVersion), gt(remoteSessions.expiresAt, new Date())))
    .limit(32);
}

// Keep independent per-desktop credentials in one HttpOnly cookie. A legacy
// single-token cookie is already a valid one-element list.
async function browserSessions(req: FastifyRequest) {
  const tokens = (req.cookies[sessionCookie] ?? '').split('.').slice(0, 32)
    .filter(token => credential.safeParse(token).success);
  if (!tokens.length) return [];
  const hashes = tokens.map(token => hashRefresh(token));
  const rows = await activeSession(inArray(remoteSessions.tokenHash, hashes));
  const ordered = tokens.flatMap((token, index) => {
    const row = rows.find(item => item.session.tokenHash === hashes[index]);
    return row ? [{...row, token}] : [];
  });
  return ordered.filter(row => row.device.userId === ordered[0].device.userId);
}

export function registerRemoteWorkspace(app: FastifyInstance) {
  const hosts = new Map<string, Host>();
  const jobs = new Map<string, Job>();
  const notified = new Map<string, number>();
  async function dispatchNotifications(deviceId: string, authVersion: number, deviceName: string,
    items: z.infer<typeof desktopNotification>[]) {
    const vapid = vapidConfig();
    if (!vapid || !items.length) return;
    const now = Date.now();
    const fresh = items.filter(item => {
      const key = `${deviceId}:${item.id}`;
      if (notified.has(key)) return false;
      notified.set(key, now);
      return true;
    });
    if (!fresh.length) return;
    const subs = await db.select({
      id: remotePushSubscriptions.id, endpoint: remotePushSubscriptions.endpoint,
      p256dh: remotePushSubscriptions.p256dh, auth: remotePushSubscriptions.auth,
    }).from(remotePushSubscriptions)
      .innerJoin(remoteSessions, eq(remotePushSubscriptions.sessionId, remoteSessions.id))
      .where(and(eq(remotePushSubscriptions.deviceId, deviceId), eq(remoteSessions.authVersion, authVersion),
        gt(remoteSessions.expiresAt, new Date())));
    const uniqueSubs = [...new Map(subs.map(sub => [sub.endpoint, sub])).values()];
    if (!uniqueSubs.length) return;
    await Promise.allSettled(fresh.flatMap(item => {
      const suffix = item.status === 'failed' ? '（失败）' : item.status === 'approval' ? '（需电脑审批）' : '';
      const payload = {
        title: `${deviceName} · ${item.title}${suffix}`,
        body: item.preview?.trim() || `${item.projectName} · 已回复`,
        tag: `bridge-${deviceId.slice(0, 8)}-${item.id}`,
        url: '/remote',
      };
      return uniqueSubs.map(async sub => {
        try {
          const outcome = await sendWebPush(sub, payload, vapid);
          if (!outcome.ok && outcome.gone) {
            await db.delete(remotePushSubscriptions).where(eq(remotePushSubscriptions.endpoint, sub.endpoint));
          } else if (!outcome.ok) {
            app.log.warn({deviceId, status: outcome.status, detail: outcome.detail}, 'remote.push.failed');
          }
        } catch (err) {
          app.log.warn({deviceId, err: err instanceof Error ? err.message : 'unknown'}, 'remote.push.error');
        }
      });
    }));
  }
  function removeJobs(filter: (job: Job) => boolean) {
    for (const job of jobs.values()) {
      if (filter(job)) job.finish({ok: false, message: '远程访问权限已变化。'});
    }
  }
  const cleanup = setInterval(() => {
    const now = new Date();
    for (const [key, host] of hosts) {
      if (host.until < now.getTime()) hosts.delete(key);
    }
    for (const [key, at] of notified) {
      if (at < now.getTime() - 600_000) notified.delete(key);
    }
    void Promise.allSettled([
      db.delete(remotePairings).where(lte(remotePairings.expiresAt, now)),
      db.delete(remoteSessions).where(lte(remoteSessions.expiresAt, now)),
    ]).then(results => {
      if (results.some(item => item.status === 'rejected')) app.log.warn('remote workspace expiry cleanup failed');
    });
  }, 300_000);
  cleanup.unref();
  app.addHook('onClose', async () => {
    clearInterval(cleanup);
    removeJobs(() => true);
  });

  void app.register(async group => {
    group.addHook('onRequest', async (_req, reply) => {
      reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
      if (!allowedOrigin) throw new ApiError(503, 'REMOTE_HTTPS_REQUIRED', '远程工作区需要 HTTPS。');
    });

    group.post('/desktop/pair', async req => {
      const {device} = await actor(req, true);
      const host = device!;
      const code = secret();
      const expiresAt = new Date(Date.now() + pairLifetime * 1000);
      await db.transaction(async tx => {
        await tx.execute(sql`select id from ${devices} where id = ${host.id} for update`);
        await tx.delete(remotePairings).where(eq(remotePairings.deviceId, host.id));
        await tx.insert(remotePairings).values({deviceId: host.id, authVersion: host.authVersion, codeHash: hashRefresh(code), expiresAt});
      });
      return {url: `${origin}/remote#pair=${code}`, expiresAt};
    });

    group.post('/pair/claim', {config: {rateLimit: {max: 12, timeWindow: '1 minute'}}}, async (req, reply) => {
      sameOrigin(req);
      const {code} = z.object({code: credential}).parse(req.body);
      const token = secret();
      const comparison = String(randomInt(1_000_000)).padStart(6, '0');
      const [pair] = await db.update(remotePairings)
        .set({state: 'WAITING', browserHash: hashRefresh(token), comparison, browserName: browserName(req)})
        .where(and(eq(remotePairings.codeHash, hashRefresh(code)), eq(remotePairings.state, 'OPEN'), gt(remotePairings.expiresAt, new Date())))
        .returning({expiresAt: remotePairings.expiresAt});
      if (!pair) throw new ApiError(410, 'REMOTE_CODE_EXPIRED', '二维码已使用或过期，请在电脑上生成新的二维码。');
      reply.setCookie(pairingCookie, token, {...cookie, expires: pair.expiresAt});
      return {comparison, expiresAt: pair.expiresAt};
    });

    group.post('/pair/status', async (req, reply) => {
      sameOrigin(req);
      const token = credential.safeParse(req.cookies[pairingCookie]);
      if (!token.success) return {state: 'EXPIRED'};
      const digest = hashRefresh(token.data);
      const fresh = secret();
      const outcome = await db.transaction(async tx => {
        const now = new Date();
        const [pair] = await tx.select().from(remotePairings)
          .where(and(eq(remotePairings.browserHash, digest), gt(remotePairings.expiresAt, now))).for('update');
        if (!pair) return {state: 'EXPIRED'} as const;
        if (pair.state === 'WAITING') return {state: 'WAITING', comparison: pair.comparison, expiresAt: pair.expiresAt} as const;
        await tx.delete(remotePairings).where(eq(remotePairings.id, pair.id));
        if (pair.state !== 'APPROVED') return {state: 'DENIED'} as const;
        const [device] = await tx.select({id: devices.id, userId: devices.userId}).from(devices)
          .innerJoin(users, eq(users.id, devices.userId))
          .where(and(eq(devices.id, pair.deviceId), eq(devices.authVersion, pair.authVersion),
            eq(devices.status, 'ACTIVE'), eq(users.status, 'ACTIVE')));
        if (!device) return {state: 'EXPIRED'} as const;
        const expiresAt = new Date(now.getTime() + sessionLifetime * 1000);
        await tx.insert(remoteSessions).values({deviceId: device.id, authVersion: pair.authVersion,
          tokenHash: hashRefresh(fresh), browserName: pair.browserName ?? '浏览器', expiresAt});
        return {state: 'CONNECTED', expiresAt, device} as const;
      });
      if (outcome.state !== 'WAITING') reply.clearCookie(pairingCookie, cookie);
      if (outcome.state === 'CONNECTED') {
        const others = (await browserSessions(req)).filter(row =>
          row.device.userId === outcome.device.userId && row.device.id !== outcome.device.id);
        const bundle = [fresh, ...others.map(row => row.token)].slice(0, 32).join('.');
        reply.setCookie(sessionCookie, bundle, {...cookie, expires: outcome.expiresAt});
        return {state: outcome.state, expiresAt: outcome.expiresAt};
      }
      return outcome;
    });

    group.post('/desktop/pair/:id', async req => {
      const {device, user} = await actor(req, true);
      const {id} = idParams.parse(req.params);
      const {approve} = z.object({approve: z.boolean()}).parse(req.body);
      const [updated] = await db.update(remotePairings).set({state: approve ? 'APPROVED' : 'DENIED'})
        .where(and(eq(remotePairings.id, id), eq(remotePairings.deviceId, device!.id),
          eq(remotePairings.authVersion, device!.authVersion), eq(remotePairings.state, 'WAITING'),
          gt(remotePairings.expiresAt, new Date()))).returning({id: remotePairings.id});
      if (!updated) throw new ApiError(410, 'REMOTE_CODE_EXPIRED', '此配对请求已失效。');
      await audit(user.id, approve ? 'remote.pair.approve' : 'remote.pair.deny', 'device', device!.id);
      return {ok: true};
    });

    group.post('/desktop/revoke', async req => {
      const {device, user} = await actor(req, true);
      const {sessionId} = z.object({sessionId: z.uuid().optional()}).parse(req.body);
      if (!sessionId) {
        hosts.delete(device!.id);
        await db.delete(remotePairings).where(eq(remotePairings.deviceId, device!.id));
      }
      await db.delete(remoteSessions).where(and(eq(remoteSessions.deviceId, device!.id),
        sessionId ? eq(remoteSessions.id, sessionId) : undefined));
      removeJobs(job => job.deviceId === device!.id && (!sessionId || job.sessionId === sessionId));
      await audit(user.id, 'remote.browser.revoke', 'device', device!.id);
      return {ok: true};
    });

    group.post('/desktop/poll', async req => {
      const {device} = await actor(req, true);
      const id = device!.id;
      const {projects, online, ready, includeAccounts, launch, composer, stage, files, notifications} = z.object({
        stage: connectionStage.optional(), files: z.boolean().default(false),
        projects: z.array(project).max(50), online: z.boolean(), ready: z.boolean(), includeAccounts: z.boolean(),
        composer: z.boolean().default(false), launch: launchState.nullable().default(null),
        notifications: z.array(desktopNotification).max(10).optional(),
      }).parse(req.body);
      const now = new Date();
      const version = device!.authVersion;
      if (online && notifications?.length) {
        void dispatchNotifications(id, version, device!.deviceName, notifications);
      }
      const previous = hosts.get(id);
      if (online && stage && (!previous || previous.until <= now.getTime() || previous.version !== version
        || previous.stage !== stage || previous.ready !== ready || previous.projects.length !== projects.length)) {
        app.log.info({deviceId: id, stage, ready, projectCount: projects.length}, 'remote.desktop.status');
      }
      if (online) hosts.set(id, {stage, files, composer, projects, version, ready, launch, until: now.getTime() + 16_000});
      else hosts.delete(id);
      const allowed = new Set(projects.map(item => item.id));
      removeJobs(job => job.deviceId === id && (!online ||
        (job.payload.kind === 'launch' ? !launch : !ready || !allowed.has(job.payload.projectId))));
      const queued = [];
      for (const job of jobs.values()) {
        if (job.deviceId !== id || job.delivered) continue;
        const [valid] = await activeSession(eq(remoteSessions.id, job.sessionId));
        if (!valid || jobs.get(job.id) !== job || job.delivered) continue;
        job.delivered = true;
        queued.push({id: job.id, ...job.payload});
        if (queued.length >= 4) break;
      }
      if (!includeAccounts) return {commands: queued};
      const [requests, sessions] = await Promise.all([
        db.select({id: remotePairings.id, comparison: remotePairings.comparison, browserName: remotePairings.browserName,
          createdAt: remotePairings.createdAt, expiresAt: remotePairings.expiresAt}).from(remotePairings)
          .where(and(eq(remotePairings.deviceId, id), eq(remotePairings.authVersion, version),
            eq(remotePairings.state, 'WAITING'), gt(remotePairings.expiresAt, now))),
        db.select({id: remoteSessions.id, browserName: remoteSessions.browserName, expiresAt: remoteSessions.expiresAt})
          .from(remoteSessions).where(and(eq(remoteSessions.deviceId, id), eq(remoteSessions.authVersion, version),
            gt(remoteSessions.expiresAt, now))),
      ]);
      return {commands: queued, requests, sessions};
    });

    group.post('/desktop/result/:id', async req => {
      const {device} = await actor(req, true);
      const {id} = idParams.parse(req.params);
      const job = jobs.get(id);
      if (job?.deviceId === device!.id && job.delivered) job.finish(result.parse(req.body));
      return {ok: true};
    });

    group.get('/workspace', async req => {
      const sessions = await browserSessions(req);
      if (!sessions.length) throw new ApiError(401, 'REMOTE_PAIR_REQUIRED');
      const terminals = sessions.map(({session, device}) => {
        const host = hosts.get(device.id);
        const online = Boolean(host && host.until > Date.now() && host.version === device.authVersion);
        return {files: online && host!.files, composer: online && host!.composer, terminalId: session.id, device: device.deviceName, online, ready: online && host!.ready,
          launch: online && !host!.ready ? host!.launch : null, expiresAt: session.expiresAt,
          projects: online ? host!.projects : []};
      });
      return {...terminals[0], terminals};
    });

    group.get('/push/config', async req => {
      const sessions = await browserSessions(req);
      if (!sessions.length) throw new ApiError(401, 'REMOTE_PAIR_REQUIRED');
      const vapid = vapidConfig();
      const ids = sessions.map(row => row.session.id);
      const existing = vapid ? await db.select({id: remotePushSubscriptions.id}).from(remotePushSubscriptions)
        .where(inArray(remotePushSubscriptions.sessionId, ids)).limit(1) : [];
      return {enabled: Boolean(vapid), publicKey: vapid?.publicKey ?? null, subscribed: existing.length > 0};
    });

    group.post('/push/subscribe', async req => {
      sameOrigin(req);
      const sessions = await browserSessions(req);
      if (!sessions.length) throw new ApiError(401, 'REMOTE_PAIR_REQUIRED');
      if (!vapidConfig()) throw new ApiError(503, 'PUSH_NOT_CONFIGURED', '服务端暂未开启推送通知。');
      const body = pushSubscribeSchema.parse(req.body);
      for (const {session, device} of sessions) {
        await db.insert(remotePushSubscriptions).values({
          sessionId: session.id, deviceId: device.id,
          endpoint: body.endpoint, p256dh: body.keys.p256dh, auth: body.keys.auth,
        }).onConflictDoUpdate({
          target: [remotePushSubscriptions.sessionId, remotePushSubscriptions.endpoint],
          set: {p256dh: body.keys.p256dh, auth: body.keys.auth},
        });
      }
      return {ok: true, count: sessions.length};
    });

    group.post('/push/unsubscribe', async req => {
      sameOrigin(req);
      const sessions = await browserSessions(req);
      if (!sessions.length) throw new ApiError(401, 'REMOTE_PAIR_REQUIRED');
      const {endpoint} = z.object({endpoint: z.string().max(2048).optional()}).parse(req.body ?? {});
      const ids = sessions.map(row => row.session.id);
      await db.delete(remotePushSubscriptions).where(and(
        inArray(remotePushSubscriptions.sessionId, ids),
        endpoint ? eq(remotePushSubscriptions.endpoint, endpoint) : undefined,
      ));
      return {ok: true};
    });

    group.post('/push/test', {config: {rateLimit: {max: 6, timeWindow: '1 minute'}}}, async req => {
      sameOrigin(req);
      const sessions = await browserSessions(req);
      if (!sessions.length) throw new ApiError(401, 'REMOTE_PAIR_REQUIRED');
      const vapid = vapidConfig();
      if (!vapid) throw new ApiError(503, 'PUSH_NOT_CONFIGURED', '服务端暂未开启推送通知。');
      const ids = sessions.map(row => row.session.id);
      const subs = await db.select({
        endpoint: remotePushSubscriptions.endpoint,
        p256dh: remotePushSubscriptions.p256dh,
        auth: remotePushSubscriptions.auth,
      }).from(remotePushSubscriptions).where(inArray(remotePushSubscriptions.sessionId, ids));
      const uniqueSubs = [...new Map(subs.map(sub => [sub.endpoint, sub])).values()];
      let sent = 0;
      let failed = 0;
      for (const sub of uniqueSubs) {
        try {
          const outcome = await sendWebPush(sub, {
            title: 'Bridge 通知已开启',
            body: '电脑上的 Codex 任务完成后将及时通知你。',
            tag: 'bridge-test',
            url: '/remote',
          }, vapid);
          if (outcome.ok) sent++;
          else {
            failed++;
            if (outcome.gone) await db.delete(remotePushSubscriptions).where(eq(remotePushSubscriptions.endpoint, sub.endpoint));
          }
        } catch {
          failed++;
        }
      }
      return {ok: sent > 0, sent, failed};
    });

    group.post('/workspace/command', async req => {
      sameOrigin(req);
      const sessions = await browserSessions(req);
      if (!sessions.length) throw new ApiError(401, 'REMOTE_PAIR_REQUIRED');
      const {terminalId} = z.object({terminalId: z.uuid().optional()}).parse(req.query);
      const selected = terminalId ? sessions.find(row => row.session.id === terminalId)
        : sessions.length === 1 ? sessions[0] : undefined;
      if (!selected) throw new ApiError(409, 'REMOTE_TERMINAL_REQUIRED', '请重新选择已授权终端。');
      const {session, device} = selected;
      const payload = command.parse(req.body);
      const host = hosts.get(device.id);
      if (!host || host.until <= Date.now() || host.version !== device.authVersion)
        throw new ApiError(409, 'REMOTE_OFFLINE', '电脑上的 Copilot Bridge 暂未连接。');
      if (!host.files && (payload.kind === 'files' || payload.kind === 'upload' || payload.kind === 'download'
        || (payload.kind === 'send' && payload.attachment)))
        throw new ApiError(409, 'REMOTE_UPDATE_REQUIRED', '请将电脑上的 Bridge 更新至 0.3.50 或更高版本。');
      if (!host.composer && (payload.kind === 'models' ||
        (payload.kind === 'send' && (payload.model || payload.effort || payload.image))))
        throw new ApiError(409, 'REMOTE_UPDATE_REQUIRED', '请更新电脑上的 Bridge 后再使用此功能。');
      if (payload.kind === 'launch') {
        if (host.ready) return {data: {starting: false}};
        if (!host.launch) throw new ApiError(409, 'REMOTE_LAUNCH_UNAVAILABLE', '这台电脑暂不支持远程启动 ChatGPT。');
        if (host.launch === 'starting') return {data: {starting: true}};
      } else if (!host.ready) {
        throw new ApiError(409, 'REMOTE_OFFLINE', '电脑上的 Codex 暂未连接。');
      } else if (!host.projects.some(item => item.id === payload.projectId)) {
        throw new ApiError(404, 'REMOTE_PROJECT_NOT_FOUND');
      }
      if (jobs.size >= 1024 || [...jobs.values()].filter(job => job.deviceId === device.id).length >= 8)
        throw new ApiError(429, 'REMOTE_BUSY', '远程任务较多，请稍后重试。');
      const id = randomUUID();
      const response = await new Promise<Result>((resolve, reject) => {
        const timeout = setTimeout(() => {
          jobs.delete(id);
          reject(new ApiError(504, 'REMOTE_TIMEOUT', '电脑未及时返回，请刷新会话确认任务状态。'));
        }, commandWait);
        jobs.set(id, {id, payload, sessionId: session.id, deviceId: device.id, delivered: false, finish: reply => {
          clearTimeout(timeout);
          jobs.delete(id);
          resolve(reply);
        }});
      });
      const [valid] = await activeSession(eq(remoteSessions.id, session.id));
      if (!valid) throw new ApiError(401, 'REMOTE_PAIR_REQUIRED');
      if (payload.kind !== 'launch' && !hosts.get(device.id)?.projects.some(item => item.id === payload.projectId))
        throw new ApiError(404, 'REMOTE_PROJECT_NOT_FOUND');
      if (!response.ok) throw new ApiError(409, 'REMOTE_COMMAND_FAILED', response.message);
      return {data: response.data};
    });
  }, {prefix: base});
}
