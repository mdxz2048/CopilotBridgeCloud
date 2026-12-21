import {describe,it,expect} from 'vitest';
import {rateStellaisleAstraPoints} from './stellaisle-rating.js';
import {ratePoints,type PointRates} from './rating.js';
const rates:PointRates={inputRate:'5.408',cachedInputRate:'0.2704',outputRate:'27.04',reasoningRate:'27.04',toolRate:'0',imageInputRate:'0',imageOutputRate:'0',minimumCharge:0};
describe('StellaIsle gpt-6.3-astra 0.0676 sale multiplier from frozen standard rates',()=>{
  it('matches ordinary point rating for standard context without cache writes',()=>{
    const usage={inputTokens:100000,cachedInputTokens:40000,outputTokens:10000,reasoningTokens:5000};
    expect(rateStellaisleAstraPoints(usage,rates)).toBe(606);
    expect(rateStellaisleAstraPoints(usage,rates,0,0)).toBe(ratePoints('MANAGED_USAGE',usage,rates));
  });
  it('applies the strict 272K long-context tier (2x input/cache, 1.5x output)',()=>{
    expect(rateStellaisleAstraPoints({inputTokens:272000,outputTokens:1},rates)).toBe(1472);
    expect(rateStellaisleAstraPoints({inputTokens:272001,outputTokens:1},rates)).toBe(2943);
  });
  it('prices 30m and 12h cache writes at the card weights in both tiers',()=>{
    expect(rateStellaisleAstraPoints({inputTokens:1000},rates,100,0)).toBe(6);
    expect(rateStellaisleAstraPoints({inputTokens:1000},rates,100,100)).toBe(7);
    expect(rateStellaisleAstraPoints({inputTokens:1000},rates,1000,0)).toBe(7);
    expect(rateStellaisleAstraPoints({inputTokens:1000},rates,1000,1000)).toBe(14);
    expect(rateStellaisleAstraPoints({inputTokens:272001},rates,272001,0)).toBe(2942);
    expect(rateStellaisleAstraPoints({inputTokens:272001},rates,272001,272001)).toBe(2942);
  });
  it('rejects invalid write counters and retains final rounding and minimum semantics',()=>{
    for(const [write,write12h] of [[-1,0],[1.5,0],[11,0],['1',0],[5,6],[5,-1]] as Array<[unknown,unknown]>)expect(()=>rateStellaisleAstraPoints({inputTokens:10},rates,write,write12h)).toThrow('INVALID_PROVIDER_USAGE');
    expect(rateStellaisleAstraPoints({inputTokens:1},rates)).toBe(1);
    expect(rateStellaisleAstraPoints({inputTokens:1},{...rates,minimumCharge:5})).toBe(5);
  });
});
