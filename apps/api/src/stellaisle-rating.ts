import {normalizeUsage,type PointRates,type NormalizedUsage} from './rating.js';

/** StellaIsle gpt-6.3-astra tier/cache-write adjustments to an immutable standard rate-card snapshot. */
export function rateStellaisleAstraPoints(raw:Partial<NormalizedUsage>,rates:PointRates,write:unknown=0,write12h:unknown=0) {
  const u=normalizeUsage(raw);
  const valid=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0;
  if(!valid(write)||!valid(write12h)||write+u.cachedInputTokens>u.inputTokens||write12h>write)throw new Error('INVALID_PROVIDER_USAGE');
  const micros=(rate:string)=>{
    if(!/^\d+(?:\.\d{1,6})?$/.test(rate))throw new Error('INVALID_RATE');
    const [a,b='']=rate.split('.');return BigInt(a)*1000000n+BigInt(b.padEnd(6,'0'));
  };
  const extended=u.inputTokens>272000;
  // Quarter-token weights relative to the standard card rates (base 4 = 1x):
  // standard input/cached 1x, 30m write 1.25x, 12h write 2.5x, output 1x;
  // long context input/cached 2x, 30m write 2x, 12h write 2x, output 1.5x.
  const write12=write12h,write30=write-write12;
  const inputWeight=BigInt(u.inputTokens-u.cachedInputTokens-write)*(extended?8n:4n)+BigInt(write30)*(extended?8n:5n)+BigInt(write12)*(extended?8n:10n);
  const cachedWeight=BigInt(u.cachedInputTokens)*(extended?8n:4n);
  const outputWeight=extended?6n:4n;
  const tokens=inputWeight*micros(rates.inputRate)+cachedWeight*micros(rates.cachedInputRate)
    +BigInt(u.outputTokens-u.reasoningTokens)*outputWeight*micros(rates.outputRate)+BigInt(u.reasoningTokens)*outputWeight*micros(rates.reasoningRate);
  const items=BigInt(u.imageInput)*micros(rates.imageInputRate)+BigInt(u.imageOutput)*micros(rates.imageOutputRate)+BigInt(u.toolCalls)*micros(rates.toolRate);
  const rounded=(tokens+items*4000n+3999999999n)/4000000000n;
  const points=rounded>BigInt(rates.minimumCharge)?rounded:BigInt(rates.minimumCharge);
  if(points>2147483647n)throw new Error('RATE_OVERFLOW');return Number(points);
}
