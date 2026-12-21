import {describe,it,expect} from 'vitest';
import {STELLAISLE_ASTRA_DISCOUNT,estimatedStellaisleAstraCost} from './stellaisle-cost-reference.js';
import {beginCostObservation} from './cost-observation.js';
import {OpenAIProvider} from './openai-provider.js';

describe('StellaIsle operator-supplied gpt-6.3-astra cost reference',()=>{
  it('prices cache reads/writes and uncached input as disjoint subsets at the measured group discount',()=>{
    expect(STELLAISLE_ASTRA_DISCOUNT).toBe(.052);
    const result=estimatedStellaisleAstraCost({inputTokens:1000,cachedInputTokens:400,outputTokens:100,providerReportedUsage:{input_tokens_details:{cache_write_tokens:100}}})!;
    expect(result.estimatedCostRmb).toBe(.00047632);
    expect(result.rateSnapshot).toMatchObject({supplierDiscount:.052,perMillion:{input:.416,cached:.0208,cacheWrite:.52,cacheWrite12h:1.04,output:2.08},cacheWriteTokens:100,cacheWrite12hTokens:0,cacheWriteUsageReported:true,source:'USER_PROVIDED_STELLAISLE_PRICE_CARD'});
  });
  it('charges 12h cache writes at their own card rate and applies the >272K long-context tier',()=>{
    const longWrite=estimatedStellaisleAstraCost({inputTokens:1000,outputTokens:0,providerReportedUsage:{input_tokens_details:{cache_write_tokens:100,cache_write_tokens_details:{ttl_12h_tokens:100}}}})!;
    expect(longWrite.estimatedCostRmb).toBe(.0004784);
    expect(longWrite.rateSnapshot).toMatchObject({cacheWrite12hTokens:100});
    expect(estimatedStellaisleAstraCost({inputTokens:272000,outputTokens:1})?.estimatedCostRmb).toBe(.11315408);
    const extended=estimatedStellaisleAstraCost({inputTokens:272001,outputTokens:1})!;
    expect(extended.estimatedCostRmb).toBe(.22630795);
    expect(extended.rateSnapshot).toMatchObject({period:'long_context',perMillion:{input:.832,cached:.0416,cacheWrite:1.04,cacheWrite12h:2.08,output:3.12}});
  });
  it('records missing cache-write usage as an estimate assumption rather than a measured zero',()=>{
    const result=estimatedStellaisleAstraCost({inputTokens:1000,cachedInputTokens:400,outputTokens:100})!;
    expect(result.estimatedCostRmb).toBe(.00046592);
    expect(result.rateSnapshot.cacheWriteUsageReported).toBe(false);
    expect(result.rateSnapshot.cacheWriteAssumption).toBe('UNREPORTED_WRITES_INCLUDED_AT_ORDINARY_INPUT_RATE');
  });
  it('keeps invalid or unavailable usage unknown',()=>{
    for(const result of [{inputTokens:-1,outputTokens:1},{inputTokens:1,cachedInputTokens:2,outputTokens:1},{inputTokens:2,cachedInputTokens:1,outputTokens:0,providerReportedUsage:{input_tokens_details:{cache_write_tokens:2}}},{inputTokens:10,outputTokens:1,providerReportedUsage:{input_tokens_details:{cache_write_tokens:5,cache_write_tokens_details:{ttl_12h_tokens:6}}}},{inputTokens:1,outputTokens:1,usageUnavailable:true}])expect(estimatedStellaisleAstraCost(result)).toBeNull();
  });
  it('isolates estimates to the StellaIsle hostname and gpt-6.3-astra, preferring reported supplier costs',async()=>{
    const stellar=new OpenAIProvider('https://cdn2.stellaisle.com/v1','fixture',1000),official=new OpenAIProvider('https://api.openai.com/v1','fixture',1000),gateai=new OpenAIProvider('https://gateai.cc/v1','fixture',1000);
    const usage={inputTokens:1000,outputTokens:100,costKind:'UNKNOWN' as const,output:[]};
    const observation=await beginCostObservation(stellar,'gpt-6.3-astra',false);
    expect(await observation.finish(usage)).toMatchObject({costSource:'USER_PROVIDED_RATE_ESTIMATE',estimatedCostRmb:.000624});
    expect(await (await beginCostObservation(official,'gpt-6.3-astra',false)).finish(usage)).toMatchObject({costSource:'UNKNOWN',estimatedCostRmb:null});
    expect(await (await beginCostObservation(gateai,'gpt-6.3-astra',false)).finish(usage)).toMatchObject({costSource:'UNKNOWN',estimatedCostRmb:null});
    expect(await (await beginCostObservation(stellar,'gpt-6.1-sol',false)).finish(usage)).toMatchObject({costSource:'UNKNOWN',estimatedCostRmb:null});
    expect(await observation.finish({...usage,providerCost:1,providerCurrency:'CNY'})).toMatchObject({costSource:'UPSTREAM_REPORTED',reportedCostRmb:1});
  });
});
