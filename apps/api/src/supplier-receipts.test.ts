import {it,expect} from 'vitest';
import {indexReceipts,receiptPoints,pollSeconds,ASTRA} from './supplier-receipts.js';
import {ModelMarkupSchema} from './model-price-reference.js';

it('keeps fixed defaults and rounds verified quota once',()=>{
  expect(ModelMarkupSchema.parse({multiplier:.0676,revision:1})).toMatchObject({pricingMode:'FIXED',costMultiplier:1.3});
  expect(receiptPoints(247,1.3)).toBe(7);
  expect(receiptPoints(500000,1.3)).toBe(13000);
  expect(receiptPoints(0,2)).toBe(0);
  expect(()=>receiptPoints(-1,2)).toThrow();
});
it('rejects duplicate, unsettled, malformed and unrelated receipts',()=>{
  const row={request_id:'abc',type:2,settled:true,quota:247,model_name:ASTRA,created_at:123};
  expect(indexReceipts([row]).get('abc')).toEqual(row);
  for(const bad of [{type:1},{settled:false},{quota:'1'},{quota:-1},{model_name:'other'}]){
    expect(indexReceipts([{...row,...bad}]).get('abc')).toBeNull();
  }
  expect(indexReceipts([row,row]).get('abc')).toBeNull();
});
it('stops with no work and limits supplier polling during failures',()=>{
  expect([0,1,12,100].map(n=>pollSeconds(n))).toEqual([0,60,15,5]);
  expect(pollSeconds(500,8)).toBe(300);
});
