import {defaultMoneyPolicy,isPeak} from './money-pricing.js';
import type {CanonicalResult,ProviderAdapter} from './provider.js';
import {estimatedGateAI61Cost} from './gateai-cost-reference.js';
import {estimatedStellaisleAstraCost} from './stellaisle-cost-reference.js';

type Balance = {checkedAt:string;balances:Array<{currency:string;total:string;granted?:string;toppedUp?:string}>};
type CostRates = {input:number;cached:number;output:number};
const round=(value:number)=>Number(value.toFixed(8));

export function estimatedDeepSeekCost(usage: Pick<CanonicalResult,'inputTokens'|'cachedInputTokens'|'outputTokens'>,rates:CostRates) {
  const input=usage.inputTokens,cached=usage.cachedInputTokens??0,output=usage.outputTokens;
  if(![input,cached,output].every(n=>Number.isSafeInteger(n)&&n>=0)||cached>input)return null;
  return round(((input-cached)*rates.input+cached*rates.cached+output*rates.output)/1_000_000);
}
export function balanceWindow(before:Balance|null,after:Balance|null) {
  if(!before||!after)return [];
  return before.balances.flatMap(b=>{
    const next=after.balances.find(a=>a.currency===b.currency);
    if(!next||![Number(b.total),Number(next.total)].every(Number.isFinite))return [];
    // A negative delta is a top-up or adjustment, never a negative model cost.
    return [{currency:b.currency,netDecrease:round(Number(b.total)-Number(next.total))}];
  });
}
export async function beginCostObservation(adapter:ProviderAdapter,modelId:string,deepseek:boolean) {
  const startedAt=new Date();
  const profile=(adapter as ProviderAdapter&{costEstimateProfile?:string}).costEstimateProfile;
  const gateai=!deepseek&&modelId==='gpt-6.1-sol'&&profile==='gateai';
  const stellaisle=!deepseek&&modelId==='gpt-6.3-astra'&&profile==='stellaisle';
  let rateSnapshot:({currency:'CNY';perMillion:CostRates;period:string;source:string;verifiedDate:string})|null=null;
  if(deepseek){
    const base=defaultMoneyPolicy.prices[modelId as keyof typeof defaultMoneyPolicy.prices];
    if(base){
      let holidays:string[]=[];try{holidays=(await (await import('./money-policy.js')).moneyPolicy()).holidayDates;}catch{/* Observation must not prevent a request. */}
      const period=isPeak(startedAt,holidays)?'peak':'offPeak';
      rateSnapshot={currency:'CNY',perMillion:base[period],period,source:'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/',verifiedDate:'2026-10-14'};
    }
  }
  return {async finish(result?:CanonicalResult){

    const gateaiEstimate=gateai&&result?estimatedGateAI61Cost(result):null;
    const stellaisleEstimate=stellaisle&&result?estimatedStellaisleAstraCost(result):null;
    const estimatedCostRmb=gateaiEstimate?.estimatedCostRmb??stellaisleEstimate?.estimatedCostRmb??(result&&!result.usageUnavailable&&rateSnapshot?estimatedDeepSeekCost(result,rateSnapshot.perMillion):null);
    const reportedCostRmb=result?.providerCost!==undefined&&Number.isFinite(result.providerCost)&&result.providerCost>=0
      ?result.providerCurrency==='CNY'?round(result.providerCost):result.providerCurrency==='USD'?round(result.providerCost*7):null:null;
    return {version:1,startedAt:startedAt.toISOString(),finishedAt:new Date().toISOString(),rateSnapshot:gateaiEstimate?.rateSnapshot??stellaisleEstimate?.rateSnapshot??rateSnapshot,
      estimatedCostRmb,reportedCostRmb,reportedUsdExchangeRate:result?.providerCurrency==='USD'?7:null,
      beforeBalance:null,afterBalance:null,observedBalanceWindow:[],
      balanceScope:'UPSTREAM_ACCOUNT_WINDOW_NOT_REQUEST',balanceStatus:'UNAVAILABLE',
      costSource:reportedCostRmb!==null?'UPSTREAM_REPORTED':gateaiEstimate||stellaisleEstimate?'USER_PROVIDED_RATE_ESTIMATE':estimatedCostRmb!==null?'OFFICIAL_RATE_ESTIMATE':'UNKNOWN'};
  }};
}
