import {purchaseTickets} from '@bridge/db';
import {recordOnlineEvent} from './online-events.js';
import {subscriptionActive} from './logic.js';
import {engagementPolicy,publicEngagement} from './engagement-policy.js';
import {enrollSignupReward} from './signup-rewards.js';
import type { FastifyInstance } from 'fastify';
import { latestWindowsRelease, MINIMUM_COMPATIBLE_CLIENT_VERSION } from './latest-release.js';
import { db, auditLogs, billingOrders, devices, models, plans, refreshTokens, releases, remotePairings, remoteSessions, subscriptions, usageRecords, users, webSessions } from '@bridge/db';
import { and, desc, eq, gte, isNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DeviceInfoV23Schema, LoginRequestSchema, RefreshRequestSchema, RegisterRequestV2Schema, RegisterRequestV24Schema, RequestEmailCodeV24Schema } from '@bridge/contract';
import { actor, admin, ApiError, audit, changeDeviceStatus, currentDeviceLimit, currentSubscription, currentUsage, allowedModels, subscriptionError } from './core.js';
import { config } from './config.js';
import { hashPassword, hashRefresh, issueAccess, newRefresh, verifyPassword } from './security.js';
import { registerReferralInTransaction, validateReferralCode } from './referral.js';
import { claimDeviceProof, verifyDeviceProof } from './device-proof.js';
import { consumeEmailCode, registrationConfig, requestEmailCode, verifyTurnstile } from './registration.js';
import { logicalCapabilities, catalogPresentation } from './instance-router.js';

const deviceSchema = DeviceInfoV23Schema;
const loginSchema = LoginRequestSchema.extend({ device: DeviceInfoV23Schema.optional(), turnstileToken: z.string().min(1).max(4096).optional(), replaceDeviceId: z.uuid().optional(), legacyDeviceId: z.uuid().optional() });
const secure = config.PUBLIC_BASE_URL.startsWith('https:');
const cookieOptions = { httpOnly: true, secure, sameSite: 'strict' as const, path: '/', maxAge: 60 * 60 * 24 * 7 };

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function registerDevice(tx: Tx, userId: string, info: z.infer<typeof deviceSchema>, replaceDeviceId?: string, passwordAuthenticated = false) {
  const [existing] = await tx.select().from(devices).where(and(eq(devices.userId,userId),eq(devices.deviceId,info.deviceId))).limit(1);
  if (existing?.status==='BLOCKED') throw new ApiError(403,'DEVICE_REVOKED');
  if (existing?.status==='ACTIVE') {
    const changedKey=Boolean(existing.publicKeyJwk&&(existing.publicKeyJwk.x!==info.publicKeyJwk.x||existing.publicKeyJwk.y!==info.publicKeyJwk.y));
    if(changedKey&&!passwordAuthenticated)throw new ApiError(403,'DEVICE_PROOF_INVALID');
    const [updated]=await tx.update(devices).set({...info,lastSeenAt:new Date(),updatedAt:new Date(),authVersion:existing.publicKeyJwk&&!changedKey?undefined:sql`${devices.authVersion}+1`}).where(eq(devices.id,existing.id)).returning();
    if(!existing.publicKeyJwk||changedKey)await tx.update(refreshTokens).set({revokedAt:new Date()}).where(eq(refreshTokens.deviceId,existing.id));
    return updated;
  }
  const [sub]=await tx.select().from(subscriptions).where(eq(subscriptions.userId,userId)).orderBy(desc(subscriptions.createdAt)).limit(1);
  if(!sub)throw new ApiError(403,'SUBSCRIPTION_REQUIRED');
  if(!subscriptionActive(sub.status,sub.currentPeriodEnd)&&(sub.currentPeriodEnd<=new Date()||sub.status==='EXPIRED'))throw new ApiError(403,'SUBSCRIPTION_EXPIRED');
  if(!['ACTIVE','TRIAL','CANCELED'].includes(sub.status))throw new ApiError(403,'SUBSCRIPTION_REQUIRED');
  const [plan]=await tx.select().from(plans).where(eq(plans.id,sub.planId)).limit(1);
  if(!plan)throw new ApiError(403,'SUBSCRIPTION_REQUIRED');
  const maximum=await currentDeviceLimit(userId,plan.maxDevices);
  const active=await tx.select().from(devices).where(and(eq(devices.userId,userId),eq(devices.status,'ACTIVE'))).orderBy(desc(devices.lastSeenAt));
  if(replaceDeviceId){
    const chosen=active.find(d=>d.id===replaceDeviceId);
    if(!chosen)throw new ApiError(404,'NOT_FOUND');
    await tx.update(devices).set({status:'REVOKED',authVersion:sql`${devices.authVersion}+1`,updatedAt:new Date()}).where(eq(devices.id,chosen.id));
    await tx.update(refreshTokens).set({revokedAt:new Date()}).where(eq(refreshTokens.deviceId,chosen.id));
    await tx.insert(auditLogs).values({actorId:userId,action:'DEVICE_REPLACED',targetType:'DEVICE',targetId:chosen.id});
  }
  if(active.length-(replaceDeviceId?1:0)>=maximum)throw new ApiError(409,'DEVICE_LIMIT_REACHED','已达到登录设备上限，请选择移除一台设备后继续登录。',{
    maxDevices:maximum,devices:active.map(d=>({id:d.id,deviceName:d.deviceName,platform:d.platform,lastSeenAt:d.lastSeenAt}))});
  if(existing){
    const [restored]=await tx.update(devices).set({...info,status:'ACTIVE',authVersion:sql`${devices.authVersion}+1`,lastSeenAt:new Date(),updatedAt:new Date()}).where(eq(devices.id,existing.id)).returning();
    return restored;
  }
  const [created]=await tx.insert(devices).values({userId,...info,lastSeenAt:new Date()}).returning();
  return created;
}
async function migrateDeviceBinding(tx:Tx,userId:string,info:z.infer<typeof deviceSchema>,legacyDeviceId?:string,authenticatedDeviceId?:string){
  if(!legacyDeviceId||legacyDeviceId===info.deviceId)return;
  const [legacy]=await tx.select().from(devices).where(and(eq(devices.userId,userId),eq(devices.deviceId,legacyDeviceId))).for('update').limit(1);
  if(!legacy)return;
  if(authenticatedDeviceId&&legacy.id!==authenticatedDeviceId)throw new ApiError(403,'DEVICE_NOT_REGISTERED');
  if(legacy.status==='BLOCKED')throw new ApiError(403,'DEVICE_REVOKED');
  const [target]=await tx.select({id:devices.id}).from(devices).where(and(eq(devices.userId,userId),eq(devices.deviceId,info.deviceId))).limit(1);
  if(target){if(authenticatedDeviceId)throw new ApiError(403,'DEVICE_NOT_REGISTERED','设备号已有绑定，请重新输入账号和密码登录。');return;}
  await tx.update(devices).set({deviceId:info.deviceId,authVersion:sql`${devices.authVersion}+1`,updatedAt:new Date()}).where(eq(devices.id,legacy.id));
  await tx.update(refreshTokens).set({revokedAt:new Date()}).where(eq(refreshTokens.deviceId,legacy.id));
  await tx.insert(auditLogs).values({actorId:userId,action:'DEVICE_ID_MIGRATED',targetType:'DEVICE',targetId:legacy.id,metadata:{previousDeviceId:legacyDeviceId,deviceId:info.deviceId}});
}
function publicUser(user: typeof users.$inferSelect) { return { id: user.id, email: user.email, role: user.role, status: user.status }; }
function publicV1Device(device: typeof devices.$inferSelect) { return { ...device, status: device.status === 'BLOCKED' ? 'REVOKED' : device.status }; }

export async function registerRoutes(app: FastifyInstance) {
  app.get('/health', async () => ({ status: 'ok', version: '0.1.0' }));
  app.get('/api/v1/auth/registration-config', async () => ({...await registrationConfig(),...publicEngagement(await engagementPolicy())}));
  app.post('/api/v1/auth/email-code', { config: { rateLimit: { max: 8, timeWindow: '1 hour' } } }, async (req, reply) => {
    if (config.STAGED_EMAIL_REGISTRATION_ENABLED !== 'true') throw new ApiError(404, 'FEATURE_DISABLED');
    if (req.headers.origin !== config.PUBLIC_BASE_URL) throw new ApiError(403, 'CSRF_REJECTED');
    const data = RequestEmailCodeV24Schema.parse(req.body);
    await verifyTurnstile(data.turnstileToken, 'registration_email_code', req.ip);
    await requestEmailCode(data.email, req.ip);
    return reply.code(202).send({ accepted: true });
  });
  app.post('/api/v1/auth/register', { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } }, async (req, reply) => {
    const staged = config.STAGED_EMAIL_REGISTRATION_ENABLED === 'true';
    if (staged && req.headers.origin !== config.PUBLIC_BASE_URL) throw new ApiError(403, 'CSRF_REJECTED');
    const data = (staged ? RegisterRequestV24Schema : RegisterRequestV2Schema).parse(req.body);
    const passwordHash = await hashPassword(data.password);
    const user = await db.transaction(async tx => {
      const [existing] = await tx.select({ id: users.id }).from(users).where(eq(users.email, data.email.toLowerCase())).limit(1);
      if (existing) throw new ApiError(409, 'EMAIL_IN_USE');
      if (staged && !(await consumeEmailCode(tx, data.email, (data as z.infer<typeof RegisterRequestV24Schema>).emailCode))) return null;
      if (data.referralCode) await validateReferralCode(tx, data.referralCode);
      const [created] = await tx.insert(users).values({ email: data.email.toLowerCase(), passwordHash }).onConflictDoNothing().returning();
      if (!created) throw new ApiError(409, 'EMAIL_IN_USE');
      if (data.referralCode) {const referral=await registerReferralInTransaction(tx, created.id, data.referralCode, undefined, req.ip);await enrollSignupReward(tx,referral);}
      await tx.insert(auditLogs).values({ actorId: created.id, action: 'USER_REGISTERED', targetType: 'USER', targetId: created.id });
      return created;
    });
    if (!user) throw new ApiError(400, 'EMAIL_CODE_INVALID');
    return reply.code(201).send({ user: publicUser(user) });
  });
  app.post('/api/v1/auth/login', { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (req, reply) => {
    if (req.headers.origin && req.headers.origin !== config.PUBLIC_BASE_URL) throw new ApiError(403, 'CSRF_REJECTED');
    const data = loginSchema.parse(req.body);
    if (!data.device && req.headers.origin !== config.PUBLIC_BASE_URL) throw new ApiError(403, 'CSRF_REJECTED');
    if (config.STAGED_EMAIL_REGISTRATION_ENABLED === 'true') {
      if (data.device) {
        if (req.headers.origin) throw new ApiError(403, 'CSRF_REJECTED');
      } else await verifyTurnstile(data.turnstileToken, 'web_login', req.ip);
    }
    const result = await db.transaction(async tx=>{
      const [user]=await tx.select().from(users).where(eq(users.email,data.email.toLowerCase())).for('update').limit(1);
      if(!user||!(await verifyPassword(user.passwordHash,data.password)))throw new ApiError(401,'INVALID_CREDENTIALS');
      if(user.status!=='ACTIVE')throw new ApiError(403,'ACCOUNT_DISABLED');
      if(data.device){
        await migrateDeviceBinding(tx,user.id,data.device,data.legacyDeviceId);
        const device=await registerDevice(tx,user.id,data.device,data.replaceDeviceId,true);
        const accessToken=await issueAccess(user.id,device.id,user.role,device.authVersion),refreshToken=newRefresh();
        await tx.insert(refreshTokens).values({userId:user.id,deviceId:device.id,tokenHash:hashRefresh(refreshToken),expiresAt:new Date(Date.now()+30*86400000)});
        await recordOnlineEvent({userId:user.id,device,ip:req.ip,source:'APP_LOGIN'},tx);
        return {user,device,accessToken,refreshToken};
      }
      const session=newRefresh();
      await tx.insert(webSessions).values({userId:user.id,tokenHash:hashRefresh(session),expiresAt:new Date(Date.now()+7*86400000)});
      await recordOnlineEvent({userId:user.id,ip:req.ip,source:'WEB_LOGIN',userAgent:req.headers['user-agent']},tx);
      return {user,session};
    });
    if(result.device){
      return {accessToken:result.accessToken,refreshToken:result.refreshToken,expiresIn:1800,user:publicUser(result.user),device:publicV1Device(result.device)};
    }
    reply.setCookie('bridge_session',result.session!,cookieOptions);
    return {user:publicUser(result.user)};
  });
  app.post('/api/v1/auth/resume',async req=>{
    const a=await actor(req);
    if(a.web||!a.device)throw new ApiError(403,'DEVICE_PROOF_INVALID');
    const data=z.object({device:deviceSchema,legacyDeviceId:z.uuid().optional(),sessionId:z.uuid()}).parse(req.body);
    return db.transaction(async tx=>{
      const [user]=await tx.select().from(users).where(eq(users.id,a.user.id)).for('update').limit(1);
      if(!user||user.status!=='ACTIVE')throw new ApiError(403,'ACCOUNT_DISABLED');
      const [current]=await tx.select().from(devices).where(eq(devices.id,a.device!.id)).for('update').limit(1);
      if(!current||current.status!=='ACTIVE'||current.authVersion!==a.device!.authVersion)throw new ApiError(403,'DEVICE_REVOKED');
      if(current.deviceId!==data.device.deviceId){
        if(current.deviceId!==data.legacyDeviceId)throw new ApiError(403,'DEVICE_NOT_REGISTERED','设备号与登录不一致，请重新登录。');
        await migrateDeviceBinding(tx,user.id,data.device,data.legacyDeviceId,current.id);
      }
      const device=await registerDevice(tx,user.id,data.device);
      const token=newRefresh();
      await tx.update(refreshTokens).set({revokedAt:new Date()}).where(and(eq(refreshTokens.deviceId,device.id),isNull(refreshTokens.revokedAt)));
      await tx.insert(refreshTokens).values({userId:user.id,deviceId:device.id,tokenHash:hashRefresh(token),expiresAt:new Date(Date.now()+30*86400000)});
      const [recorded]=await tx.select({id:auditLogs.id}).from(auditLogs).where(and(eq(auditLogs.action,'USER_ONLINE'),eq(auditLogs.actorId,user.id),eq(auditLogs.targetId,device.id),sql`${auditLogs.metadata}->>'loginSessionId'=${data.sessionId}`)).limit(1);
      if(!recorded)await recordOnlineEvent({userId:user.id,device,ip:req.ip,source:'APP_START',loginSessionId:data.sessionId},tx);
      return {user:publicUser(user),device:publicV1Device(device),accessToken:await issueAccess(user.id,device.id,user.role,device.authVersion),refreshToken:token,expiresIn:1800};
    });
  });
  app.post('/api/v1/auth/refresh', { config: { rateLimit: { max: 30, timeWindow: '15 minutes' } } }, async req => {
    const { refreshToken } = RefreshRequestSchema.parse(req.body);
    const tokenHash = hashRefresh(refreshToken);
    const [proofDevice] = await db.select({ id: devices.id, publicKeyJwk: devices.publicKeyJwk }).from(refreshTokens)
      .innerJoin(devices, eq(refreshTokens.deviceId, devices.id))
      .where(and(eq(refreshTokens.tokenHash, tokenHash), sql`${refreshTokens.revokedAt} is null`, gte(refreshTokens.expiresAt, new Date()))).limit(1);
    if (!proofDevice) throw new ApiError(401, 'UNAUTHORIZED');
    await claimDeviceProof(proofDevice.id, await verifyDeviceProof(req, proofDevice.publicKeyJwk, refreshToken));
    return db.transaction(async tx => {
      const [candidate] = await tx.select({ deviceId: refreshTokens.deviceId }).from(refreshTokens)
        .where(and(eq(refreshTokens.tokenHash, tokenHash), sql`${refreshTokens.revokedAt} is null`, gte(refreshTokens.expiresAt, new Date()))).limit(1);
      if (!candidate) throw new ApiError(401, 'UNAUTHORIZED');
      const [device] = await tx.select().from(devices).where(eq(devices.id, candidate.deviceId)).for('update').limit(1);
      const [old] = await tx.update(refreshTokens).set({ revokedAt: new Date() }).where(and(eq(refreshTokens.tokenHash, tokenHash), sql`${refreshTokens.revokedAt} is null`, gte(refreshTokens.expiresAt, new Date()))).returning();
      if (!old) throw new ApiError(401, 'UNAUTHORIZED');
      const [user] = await tx.select().from(users).where(eq(users.id, old.userId)).limit(1);
      if (!user || user.status !== 'ACTIVE' || !device || device.id !== old.deviceId || device.status !== 'ACTIVE') throw new ApiError(403, 'DEVICE_REVOKED');
      const next = newRefresh();
      await tx.insert(refreshTokens).values({ userId: user.id, deviceId: device.id, tokenHash: hashRefresh(next), expiresAt: new Date(Date.now() + 30 * 86400000) });
      return { accessToken: await issueAccess(user.id, device.id, user.role, device.authVersion), refreshToken: next, expiresIn: 1800, device:publicV1Device(device) };
    });
  });
  app.post('/api/v1/auth/logout', async (req, reply) => {
    const a = await actor(req);
    if (a.web) {
      const token = req.cookies.bridge_session;
      if (token) await db.update(webSessions).set({ revokedAt: new Date() }).where(eq(webSessions.tokenHash, hashRefresh(token)));
      reply.clearCookie('bridge_session', { path: '/' });
    } else {
      const token = (req.body as { refreshToken?: string } | undefined)?.refreshToken;
      if (token) await db.update(refreshTokens).set({ revokedAt: new Date() }).where(and(eq(refreshTokens.userId, a.user.id), eq(refreshTokens.tokenHash, hashRefresh(token))));
    }
    if (a.device) {
      const deviceId = a.device.id;
      await db.transaction(async tx => {
        await tx.delete(remotePairings).where(eq(remotePairings.deviceId, deviceId));
        await tx.delete(remoteSessions).where(eq(remoteSessions.deviceId, deviceId));
        await tx.update(purchaseTickets).set({revokedAt:new Date()})
          .where(and(eq(purchaseTickets.userId,a.user.id),eq(purchaseTickets.deviceId,deviceId),isNull(purchaseTickets.revokedAt)));
      });
    }
    return { ok: true };
  });
  app.get('/api/v1/auth/me', async req => ({ user: publicUser((await actor(req)).user) }));

  app.post('/api/v1/devices/register', async req => {
    const a = await actor(req);
    const info = deviceSchema.parse(req.body);
    if (!a.device || a.device.deviceId !== info.deviceId) throw new ApiError(403, 'DEVICE_PROOF_INVALID');
    return db.transaction(async tx=>{
      await tx.execute(sql`select id from users where id=${a.user.id} for update`);
      const [current]=await tx.select().from(devices).where(eq(devices.id,a.device!.id)).limit(1);
      if(!current||current.status!=='ACTIVE'||current.authVersion!==a.device!.authVersion)throw new ApiError(403,'DEVICE_REVOKED');
      return {device:publicV1Device(await registerDevice(tx,a.user.id,info))};
    });
  });
  app.get('/api/v1/devices', async req => ({ data: (await db.select().from(devices).where(eq(devices.userId, (await actor(req)).user.id)).orderBy(desc(devices.activatedAt))).map(publicV1Device) }));
  app.delete('/api/v1/devices/:id', async req => {
    const a = await actor(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const device = await changeDeviceStatus(id, 'REVOKED', a.user.id);
    await audit(a.user.id, 'DEVICE_REVOKED', 'DEVICE', device.id);
    return { device: publicV1Device(device) };
  });
  app.get('/api/v1/plans', async () => ({ data: await db.select().from(plans).where(eq(plans.enabled, true)) }));
  app.get('/api/v1/models', async req => {
    const a = await actor(req);
    const active = await currentSubscription(a.user.id);
    return { data: active ? (await allowedModels(a.user.id, active.plan.id)).map(({ model, candidates }) => ({ id: model.id, publicId: model.publicId, displayName: model.displayName, supportsTools:candidates.some(c=>c.instance.capabilities.tools===true), supportsVision:candidates.some(c=>c.instance.capabilities.vision===true), supportsReasoning:candidates.some(c=>c.instance.capabilities.reasoning===true), ...catalogPresentation(candidates) })) : [] };
  });
  app.get('/api/v1/subscription', async req => {
    const a = await actor(req);
    return await currentSubscription(a.user.id) ?? { subscription: null, plan: null };
  });
  app.post('/api/v1/subscription/cancel', async req => {
    const a = await actor(req);
    const active = await currentSubscription(a.user.id);
    if (!active) throw await subscriptionError(a.user.id);
    const [subscription] = await db.update(subscriptions).set({ cancelAtPeriodEnd: true }).where(eq(subscriptions.id, active.subscription.id)).returning();
    await audit(a.user.id, 'SUBSCRIPTION_CANCEL_SCHEDULED', 'SUBSCRIPTION', subscription.id);
    return { subscription };
  });
  app.get('/api/v1/account', async req => {
    const a = await actor(req);
    const active = await currentSubscription(a.user.id);
    const deviceRows = await db.select().from(devices).where(eq(devices.userId, a.user.id));
    return { user: publicUser(a.user), subscription: active?.subscription ?? null, plan: active?.plan ?? null, devices: deviceRows.map(publicV1Device), usage: active ? await currentUsage(a.user.id, active.subscription, active.plan) : null };
  });
  app.get('/api/v1/usage/current', async req => {
    const a = await actor(req);
    const active = await currentSubscription(a.user.id);
    return active ? await currentUsage(a.user.id, active.subscription, active.plan) : { tokens: 0, credit: 0, requests: 0, tokenLimit: 0, creditLimit: 0, percent: 0, threshold: 0 };
  });
  app.get('/api/v1/usage/history', async req => ({ data: await db.select({ id: usageRecords.id, status: usageRecords.status, inputTokens: usageRecords.inputTokens, outputTokens: usageRecords.outputTokens, totalTokens: usageRecords.totalTokens, usageCredit: usageRecords.usageCredit, createdAt: usageRecords.createdAt }).from(usageRecords).where(eq(usageRecords.userId, (await actor(req)).user.id)).orderBy(desc(usageRecords.createdAt)).limit(100) }));
  async function latestRelease() {
    return latestWindowsRelease(await db.select().from(releases).where(and(eq(releases.published, true), eq(releases.channel, 'stable'), eq(releases.platform, 'windows'), eq(releases.arch, 'x64'))));
  }
  app.get('/api/v1/client/config', async (_req,reply) => {reply.header('Cache-Control','no-store');const version=(await latestRelease())?.version??'0.1.0';return { minimumVersion: MINIMUM_COMPATIBLE_CLIENT_VERSION, latestVersion:version, maintenance:false, features:{cloudGateway:true},...publicEngagement(await engagementPolicy()) };});
  app.get('/api/v1/releases', async () => ({ data: await db.select().from(releases).where(eq(releases.published, true)).orderBy(desc(releases.createdAt)) }));
  app.get('/api/v1/releases/download', async (_req, reply) => {
    const release=await latestRelease();
    if(!release)throw new ApiError(404,'NOT_FOUND','平台暂无可下载的正式版本。');
    const target=new URL(release.downloadUrl),base=new URL(config.PUBLIC_BASE_URL);
    if(target.origin!==base.origin||!['https:','http:'].includes(target.protocol)||target.username||target.password)throw new ApiError(503,'RELEASE_UNAVAILABLE');
    return reply.header('Cache-Control','no-store').redirect(target.toString());
  });
  app.get('/api/v1/releases/latest', async () => {
    return { release: await latestRelease() };
  });
  app.get('/api/v1/billing/orders/:id', async req => {
    const a = await actor(req);
    const id = z.uuid().parse((req.params as { id: string }).id);
    const [order] = await db.select().from(billingOrders).where(and(eq(billingOrders.id, id), eq(billingOrders.userId, a.user.id))).limit(1);
    if (!order) throw new ApiError(404, 'NOT_FOUND');
    return order;
  });
  app.post('/api/v1/billing/orders', async (req, reply) => {
    const a = await actor(req);
    const { plan: planCode, paymentProvider } = z.object({ plan: z.enum(['STANDARD', 'PRO']), paymentProvider: z.enum(['MANUAL', 'WECHAT_PAY', 'ALIPAY']) }).parse(req.body);
    const [plan] = await db.select().from(plans).where(and(eq(plans.code, planCode), eq(plans.enabled, true))).limit(1);
    if (!plan) throw new ApiError(404, 'PLAN_NOT_FOUND');
    if (paymentProvider !== 'MANUAL') throw new ApiError(503, 'PAYMENT_PROVIDER_NOT_CONNECTED', '扫码支付暂未开通');
    const [order] = await db.insert(billingOrders).values({ orderNo: `CB${Date.now()}${randomUUID().slice(0, 8)}`, userId: a.user.id, planId: plan.id, amount: plan.monthlyPrice, currency: plan.currency, provider: paymentProvider, expiresAt: new Date(Date.now() + 24 * 3600000) }).returning();
    return reply.code(201).send({ orderId: order.id, status: order.status, amount: Number(order.amount), currency: order.currency, payment: { type: 'MANUAL', qrCodePayload: null } });
  });
}
