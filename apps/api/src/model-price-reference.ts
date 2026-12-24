import {z} from 'zod';
import {isPeak,POINTS_PER_RMB,defaultMoneyPolicy} from './money-pricing.js';
import {findBailianPreset} from './bailian-catalog.js';

export const ModelMarkupSchema=z.object({
 pricingMode:z.enum(['FIXED','ACTUAL']).default('FIXED'),
 costMultiplier:z.number().min(.01).max(100).multipleOf(.0001).default(1.3),
 multiplier:z.number().min(.01).max(100),revision:z.number().int().nonnegative()}).strict();
export type ModelMarkup=z.infer<typeof ModelMarkupSchema>;
type Prices={input:number;cached:number;output:number};
export type PriceReference={source:'OFFICIAL_DEEPSEEK'|'OFFICIAL_BAILIAN'|'CONFIGURED_REFERENCE'|'USER_PROVIDED_REFERENCE';label:string;costMultiplier?:number;periods:Array<{id:string;label:string;prices:Prices}>};
export function modelPriceReference(family:string,model:string,prices:Record<string,{offPeak:Prices;peak:Prices}>):PriceReference|null {
 if(family==='deepseek'&&prices[model]){
  const base=defaultMoneyPolicy.prices[model as keyof typeof defaultMoneyPolicy.prices];
  const official=base&&(['offPeak','peak'] as const).every(period=>(['input','cached','output'] as const).every(part=>base[period][part]===prices[model][period][part]));
  return {costMultiplier:1,source:official?'OFFICIAL_DEEPSEEK':'CONFIGURED_REFERENCE',label:official?'DeepSeek 人民币峰谷基准':'已配置价格基准（不是已核对的供应商账单）',periods:[{id:'offPeak',label:'空闲时段',prices:prices[model].offPeak},{id:'peak',label:'高峰时段',prices:prices[model].peak}]};
 }
 if(family==='bailian'){
  const preset=findBailianPreset(model);
  if(!preset)return null;
  return {source:'OFFICIAL_BAILIAN',label:'阿里云百炼北京地域官方人民币价目（长上下文阶梯按基础档计）',periods:preset.periods};
 }
 // Explicit prices supplied by the operator; never treated as measured supplier cost.
 if(family==='openai'&&model==='gpt-6.1-sol')return {costMultiplier:.1,source:'USER_PROVIDED_REFERENCE',label:'GateAI GPT-6.1 Sol 人民币价目 · CNY 2 / 0.1 / 10，不换汇；实际成本未验证',periods:[{id:'standard',label:'标准（人民币／百万 Token）',prices:{input:2,cached:.1,output:10}}]};
 if(family==='openai'&&model==='gpt-6-sol')return {source:'USER_PROVIDED_REFERENCE',label:'已提供 gpt-6-sol 中转价目 · USD 2 / 0.1 / 10，汇率 7；实际成本未验证',periods:[{id:'standard',label:'标准',prices:{input:14,cached:.7,output:70}}]};
 // Operator-confirmed StellaIsle (飓星API) card for gpt-6.3-astra, settled in CNY.
 // The relay's group multiplier measured ~0.052 of the card across three billing
 // windows, so costMultiplier records that discount (the sale multiplier is
 // applied to the card prices and shows the real user price in the admin UI).
 if(family==='openai'&&model==='gpt-6.3-astra')return {costMultiplier:.052,source:'USER_PROVIDED_REFERENCE',label:'飓星API GPT-6.3 Astra 人民币价目（标准 ≤272K：¥8 / ¥0.4 / ¥40；长上下文 >272K：¥16 / ¥0.8 / ¥60，均按每百万 Token）· 实测分组折扣约 0.052，不换汇；实际成本按此估算',periods:[
  {id:'standard',label:'标准（≤272K 输入，人民币／百万 Token）',prices:{input:8,cached:.4,output:40}},
  {id:'long_context',label:'长上下文（>272K 输入，人民币／百万 Token）',prices:{input:16,cached:.8,output:60}},
 ]};
 return null;
}
export function referenceRates(reference:PriceReference,multiplier:number,holidays:string[],at=new Date()) {
 ModelMarkupSchema.shape.multiplier.parse(multiplier);
 const chosen=reference.periods.find(p=>p.id===(isPeak(at,holidays)?'peak':'offPeak'))??reference.periods[0];
 const convert=(n:number)=>(n*multiplier*POINTS_PER_RMB/1000).toFixed(6);
 return {inputRate:convert(chosen.prices.input),outputRate:convert(chosen.prices.output),cachedInputRate:convert(chosen.prices.cached),reasoningRate:convert(chosen.prices.output),imageInputRate:'0.000000',imageOutputRate:'0.000000',toolRate:'0.000000',minimumCharge:0};
}
