export const ASTRA = 'gpt-6.3-astra';
export const STELLAR_PROVIDER = 'OPENAI_B507FEE52916';
export type Receipt = {request_id:string;quota:number;model_name:string;created_at:number};
export function indexReceipts(rows:unknown[]) {
  const indexed=new Map<string,Receipt|null>();
  for(const row of rows){
    if(!row||typeof row!=='object')continue;
    const r=row as Receipt & {type:number;settled:boolean};
    if(typeof r.request_id!=='string'||!r.request_id)continue;
    // Duplicate or unsettled rows cannot authorize a debit.
    const valid=!indexed.has(r.request_id)&&r.type===2&&r.settled===true&&r.model_name===ASTRA
      &&Number.isSafeInteger(r.created_at)&&r.created_at>0&&Number.isSafeInteger(r.quota)&&r.quota>=0;
    indexed.set(r.request_id,valid?r:null);
  }
  return indexed;
}

// 500,000 supplier quota units per CNY, 10,000 wallet points per CNY.
// Round up once, after multiplying, just like other managed rates.
export function receiptPoints(quota:number,multiplier:number){
  if(!Number.isSafeInteger(quota)||quota<0||!Number.isFinite(multiplier)||multiplier<.01||multiplier>100)
    throw Error('INVALID_RECEIPT');
  const points=(BigInt(quota)*BigInt(Math.round(multiplier*10000))+499999n)/500000n;
  if(points>2147483647n)throw Error('RATE_OVERFLOW');
  return Number(points);
}
export function pollSeconds(count:number,failures=0){
  if(!count)return 0;
  if(failures)return Math.min(300,15*2**Math.min(5,failures));
  return count>=100?5:count>=10?15:60;
}
