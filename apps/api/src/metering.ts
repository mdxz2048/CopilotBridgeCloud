import { accumulateDeviceCharge } from './device-billing.js';
import {receiptPoints,type Receipt} from './supplier-receipts.js';
import { costReservations, aiRequests, db, devices, rateCards, rateCardVersions, usageEvents, wallets } from '@bridge/db';
import { and, desc, eq, gt, isNull, lte, or } from 'drizzle-orm';
import { ApiError } from './core.js';
import { normalizeUsage, ratePoints, type BillingPolicy, type NormalizedUsage, type PointRates } from './rating.js';
import { reservedPoints, applyWalletChange, walletSummary } from './wallet.js';
import type { BillingMode } from './billing-mode.js';
import {rateGateAI61Points} from './gateai-rating.js';
import {rateStellaisleAstraPoints} from './stellaisle-rating.js';

export type RequestState = 'COMPLETED' | 'CLIENT_DISCONNECTED' | 'PROVIDER_ERROR';
export type MeteredResult = {
  actual?: {multiplier:number;revision:number;supplierId?:string};
  usage?: Partial<NormalizedUsage>; usageUnavailable?: boolean; providerReportedUsage?: Record<string, unknown>;
  providerCost?: string; providerCurrency?: string; completedAt?: Date;costAudit?:Record<string,unknown>;
};

export function hasObservedUpstreamTextDelta(previous: boolean, delta: string) {
  return previous || delta.length > 0;
}

export function interruptedStreamUsageUnavailable(observedTextDelta: boolean, observedUsage: boolean) {
  return observedTextDelta && !observedUsage;
}

export function evaluateMeteredUsage(result: MeteredResult, policy: BillingPolicy, version: PointRates | undefined, mode: Exclude<BillingMode, 'OFF'>) {
  let meteringError = result.usageUnavailable === true;
  let usage;
  try { usage = normalizeUsage(result.usage ?? {}); }
  catch { meteringError = true; usage = normalizeUsage({}); }
  const hasObservedUsage = Object.values(usage).some(value => value > 0);
  let rated = 0;
  let ratingError = false;
  if (hasObservedUsage && !meteringError) {
    try {
      const snapshot=result.costAudit?.rateSnapshot as Record<string,unknown>|undefined;
      const gateai=policy==='MANAGED_USAGE'&&snapshot?.source==='USER_PROVIDED_GATEAI_PRICE_CARD'&&snapshot.model==='gpt-6.1-sol';
      const astra=policy==='MANAGED_USAGE'&&snapshot?.source==='USER_PROVIDED_STELLAISLE_PRICE_CARD'&&snapshot.model==='gpt-6.3-astra';
      if(gateai){if(!version)throw new Error('RATE_CARD_REQUIRED');rated=rateGateAI61Points(usage,version,snapshot.cacheWriteTokens??0);}
      else if(astra){if(!version)throw new Error('RATE_CARD_REQUIRED');rated=rateStellaisleAstraPoints(usage,version,snapshot.cacheWriteTokens??0,snapshot.cacheWrite12hTokens??0);}
      else rated = ratePoints(policy, usage, version);
    }
    catch { ratingError = true; }
  }
  const billingStatus = meteringError ? 'METERING_ERROR' : ratingError ? 'UNRATED' : !hasObservedUsage ? 'NO_USAGE' : mode === 'SHADOW' ? 'SHADOW' : 'SETTLED';
  return { usage, rated, meteringError, ratingError, billingStatus };
}

export async function activeRateVersion(providerId: string, modelId: string, billingPolicy: BillingPolicy, at = new Date()) {
  const [rate] = await db.select({ version: rateCardVersions }).from(rateCardVersions)
    .innerJoin(rateCards, eq(rateCardVersions.rateCardId, rateCards.id))
    .where(and(eq(rateCards.providerId, providerId), eq(rateCards.modelId, modelId), eq(rateCards.billingPolicy, billingPolicy),
      eq(rateCardVersions.status, 'ACTIVE'), or(isNull(rateCardVersions.effectiveFrom), lte(rateCardVersions.effectiveFrom, at)),
      or(isNull(rateCardVersions.effectiveTo), gt(rateCardVersions.effectiveTo, at))))
    .orderBy(desc(rateCardVersions.version)).limit(1);
  return rate?.version ?? null;
}

export async function preflightPoints(userId: string, providerId: string, modelId: string, policy: BillingPolicy) {
  if (policy === 'LOCAL_USAGE') return { rate: null };
  const rate = await activeRateVersion(providerId, modelId, policy);
  if (!rate) throw new ApiError(503, 'RATE_CARD_UNAVAILABLE');
  // Metering anomalies never block unrelated conversations. An exhausted wallet
  // blocks new billed requests; an administrator credit takes effect immediately.
  if ((await walletSummary(userId)).balance <= 0)
    throw new ApiError(402, 'INSUFFICIENT_POINTS', '余额不足，请打开 Copilot Bridge，点击「充值」，到账后重试。');
  return { rate };
}

export async function createAiRequest(input: {
  responseId: string; userId: string; deviceId: string; providerId: string; modelId: string;
  billingPolicy: BillingPolicy; rateCardVersionId?: string | null; legacyUsageRecordId?: string;
}) {
  const [request] = await db.insert(aiRequests).values({ ...input, status: 'STARTED', startedAt: new Date() }).returning();
  return request;
}

type FinalEvent=typeof usageEvents.$inferSelect;
type Settlement=FinalEvent|Pick<FinalEvent,'pointsRated'|'pointsCharged'|'billingStatus'>;
export function settleAiRequest(requestId:string,state:RequestState,result:MeteredResult & {actual?:never},mode?:Exclude<BillingMode,'OFF'>):Promise<FinalEvent>;
export function settleAiRequest(requestId:string,state:RequestState,result:MeteredResult,mode?:Exclude<BillingMode,'OFF'>,receipt?:Receipt):Promise<Settlement>;
export async function settleAiRequest(requestId: string, state: RequestState, result: MeteredResult, mode: Exclude<BillingMode, 'OFF'> = 'ENFORCED', receipt?:Receipt) {
  return db.transaction(async tx => {
    const [request] = await tx.select().from(aiRequests).where(eq(aiRequests.id, requestId)).for('update').limit(1);
    if (!request) throw new ApiError(404, 'REQUEST_NOT_FOUND');
    const [existing] = await tx.select().from(usageEvents).where(eq(usageEvents.requestId, requestId)).limit(1);
    if (existing) return existing;
    const [pending]=await tx.select().from(costReservations).where(eq(costReservations.requestId,requestId)).for('update').limit(1);
    if(pending){
      if(!receipt||pending.state!=='PENDING'||pending.supplierId!==receipt.request_id)
        return {pointsCharged:0,pointsRated:pending.held,billingStatus:pending.state};
      result=pending.payload.result as MeteredResult;
      state=pending.payload.state as RequestState;
      result.completedAt=pending.createdAt;
      if(!result.actual||mode!=='ENFORCED')throw Error('INVALID_RESERVATION');
    }else if(receipt)throw Error('UNKNOWN_RESERVATION');
    // Match login/heartbeat order (device → wallet → billing counter). Holding
    // key-share before the counter also makes its later usage-event FK safe.
    await tx.select({ id: devices.id }).from(devices).where(eq(devices.id, request.deviceId)).for('key share').limit(1);
    const [version] = request.rateCardVersionId
      ? await tx.select().from(rateCardVersions).where(eq(rateCardVersions.id, request.rateCardVersionId)).limit(1)
      : [];
    const { usage, rated:fixedRated, meteringError, ratingError, billingStatus: initialStatus } = evaluateMeteredUsage(
      result, request.billingPolicy as BillingPolicy, version ?? undefined, mode);
    let rated=fixedRated;
    if(result.actual&&request.billingPolicy==='MANAGED_USAGE'&&mode==='ENFORCED'){
      const {multiplier,supplierId,revision}=result.actual;
      const [wallet]=await tx.select().from(wallets).where(eq(wallets.userId,request.userId)).for('update').limit(1);
      if(!receipt){
        const estimate=Number(result.costAudit?.estimatedCostRmb);
        const wanted=Number.isFinite(estimate)&&estimate>0?Math.ceil(estimate*multiplier*10000):fixedRated;
        const available=Math.max(0,(wallet?.balance??0)-await reservedPoints(tx,request.userId));
        const valid=!!supplierId&&/^[A-Za-z0-9_-]{8,128}$/.test(supplierId)&&!result.providerReportedUsage?.bridge_protocol_recovery;
        const item={requestId,userId:request.userId,providerId:request.providerId,payload:{state,result},
          supplierId:valid?supplierId:null,held:valid?Math.min(wanted,available):0,state:valid?'PENDING':'REVIEW'};
        const [inserted]=await tx.insert(costReservations).values(item).onConflictDoNothing().returning();
        if(!inserted)await tx.insert(costReservations).values({...item,supplierId:null,held:0,state:'REVIEW'});
        await tx.update(aiRequests).set({status:state,completedAt:new Date()}).where(eq(aiRequests.id,requestId));
        return {pointsRated:inserted?.held??0,pointsCharged:0,billingStatus:inserted?.state??'REVIEW'};
      }
      rated=receiptPoints(receipt.quota,multiplier);
      result.providerCost=(receipt.quota/500000).toFixed(8);
      result.providerCurrency='CNY';
      result.costAudit={...result.costAudit,reportedCostRmb:Number(result.providerCost),costSource:'UPSTREAM_REPORTED',
        supplierId,quota:receipt.quota,pricingMode:'ACTUAL',multiplier,revision,reservedPoints:pending.held};
      await tx.update(costReservations).set({state:'FINAL',updatedAt:new Date(),payload:{quota:receipt.quota,multiplier,revision}})
        .where(eq(costReservations.requestId,requestId));
    }
    let charged = 0;
    let walletAfter:number|null=null;
    let billingStatus = receipt?'SETTLED':initialStatus;
    if (rated > 0 && mode === 'ENFORCED') {
      try {
        const debit=await applyWalletChange(tx, { userId: request.userId, points: -rated, type: 'USAGE', referenceType: 'AI_REQUEST', referenceId: request.id, idempotencyKey: `usage:${request.id}` });
        charged = rated;walletAfter=debit.transaction.balanceAfter;
      } catch (error) {
        if (!(error instanceof ApiError && error.code === 'INSUFFICIENT_POINTS')) throw error;
        // The full debit failed before writing a ledger entry and still holds
        // the wallet lock. Consume only the available balance, preserving the
        // unpaid difference and preventing repeated requests on a tiny balance.
        const [wallet] = await tx.select().from(wallets).where(eq(wallets.userId, request.userId)).for('update').limit(1);
        const available = Math.max(0,(wallet?.balance ?? 0)-await reservedPoints(tx,request.userId));
        if (available > 0) {
          const debit=await applyWalletChange(tx, { userId: request.userId, points: -available, type: 'USAGE', referenceType: 'AI_REQUEST', referenceId: request.id, idempotencyKey: `usage:${request.id}` });
          charged = available;walletAfter=debit.transaction.balanceAfter;
        }
        billingStatus = 'UNPAID';
      }
    }
    await accumulateDeviceCharge(tx, request.userId, request.deviceId, charged);
    const reported=result.providerReportedUsage ?? (meteringError && result.usage ? result.usage as Record<string, unknown> : null);
    const providerReportedUsage=result.costAudit?{...reported,bridge_cost_audit:{...result.costAudit,userChargedRmb:charged/10000,walletBeforeRmb:walletAfter===null?null:(walletAfter+charged)/10000,walletAfterRmb:walletAfter===null?null:walletAfter/10000}}:reported;
    const [event] = await tx.insert(usageEvents).values({
      requestId, eventKey: `final:${requestId}`, userId: request.userId, deviceId: request.deviceId,
      providerId: request.providerId, modelId: request.modelId, ...usage,
      providerReportedUsage, providerCost: result.providerCost ?? null, providerCurrency: result.providerCurrency ?? null,
      rateCardVersionId: request.rateCardVersionId, pointsRated: rated, pointsCharged: charged, billingStatus,
      billingPolicy: request.billingPolicy, startedAt: request.startedAt ?? request.createdAt, completedAt: result.completedAt ?? new Date(),
    }).returning();
    await tx.update(aiRequests).set({ status: state, completedAt: event.completedAt,
      errorCode: result.usageUnavailable ? 'COPILOT_USAGE_UNAVAILABLE' : meteringError ? 'INVALID_PROVIDER_USAGE' : ratingError ? 'UNRATED_USAGE' : state === 'PROVIDER_ERROR' ? 'PROVIDER_UNAVAILABLE' : null }).where(eq(aiRequests.id, requestId));
    return event;
  });
}
