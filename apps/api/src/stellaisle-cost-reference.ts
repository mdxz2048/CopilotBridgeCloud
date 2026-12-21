import type {CanonicalResult} from './provider.js';

// Operator-confirmed StellaIsle (飓星API) gpt-6.3-astra price card; estimates,
// not supplier receipts. CNY per million tokens. The relay displays CNY
// (quota_display_type=CNY, quota_per_unit=500000, usd_exchange_rate=1) and the
// key's group settled at ~0.052x of the card across three observed deductions.
export const STELLAISLE_ASTRA_DISCOUNT=.052;

export function estimatedStellaisleAstraCost(result:Pick<CanonicalResult,'inputTokens'|'cachedInputTokens'|'outputTokens'|'providerReportedUsage'|'usageUnavailable'>) {
  if(result.usageUnavailable)return null;
  const input=result.inputTokens,cached=result.cachedInputTokens??0,output=result.outputTokens;
  const details=result.providerReportedUsage?.input_tokens_details as Record<string,unknown>|undefined;
  const reportedWrite=details?.cache_write_tokens;
  const write=reportedWrite===undefined?0:reportedWrite;
  const writeDetails=details?.cache_write_tokens_details as Record<string,unknown>|undefined;
  const reported12h=writeDetails?.ttl_12h_tokens;
  const write12h=reported12h===undefined?0:reported12h;
  if(![input,cached,output,write,write12h].every(n=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0))return null;
  if(cached+(write as number)>input||(write12h as number)>(write as number))return null;
  const extended=input>272000;
  const referenceCny=extended?{input:16,cached:.8,cacheWrite:20,cacheWrite12h:40,output:60}:{input:8,cached:.4,cacheWrite:10,cacheWrite12h:20,output:40};
  const discounted=(n:number)=>Number((n*STELLAISLE_ASTRA_DISCOUNT).toFixed(8));
  const perMillion={input:discounted(referenceCny.input),cached:discounted(referenceCny.cached),cacheWrite:discounted(referenceCny.cacheWrite),cacheWrite12h:discounted(referenceCny.cacheWrite12h),output:discounted(referenceCny.output)};
  const writeTotal=write as number,write12=write12h as number,write30=writeTotal-write12;
  const estimatedCostRmb=Number((((input-cached-writeTotal)*perMillion.input+cached*perMillion.cached+write30*perMillion.cacheWrite+write12*perMillion.cacheWrite12h+output*perMillion.output)/1_000_000).toFixed(8));
  return {estimatedCostRmb,rateSnapshot:{currency:'CNY',referenceCurrency:'CNY',perMillion,referencePerMillion:referenceCny,supplierDiscount:STELLAISLE_ASTRA_DISCOUNT,period:extended?'long_context':'standard',
    source:'USER_PROVIDED_STELLAISLE_PRICE_CARD',referenceDate:'2026-12-21',model:'gpt-6.3-astra',thresholdInputTokens:272000,
    cacheWriteTokens:writeTotal,cacheWrite12hTokens:write12,cacheWriteUsageReported:reportedWrite!==undefined,
    cacheWriteAssumption:reportedWrite===undefined?'UNREPORTED_WRITES_INCLUDED_AT_ORDINARY_INPUT_RATE':null,
    extendedCacheRatesAssumedFromCard:extended}};
}
