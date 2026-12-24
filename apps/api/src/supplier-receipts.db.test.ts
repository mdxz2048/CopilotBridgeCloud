import {afterAll,beforeAll,describe,it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {eq} from 'drizzle-orm';

describe.skipIf(!process.env.V2_TEST_DATABASE_URL)('Batch receipt settlement on isolated PostgreSQL',()=>{
  let data:typeof import('@bridge/db'),meter:typeof import('./metering.js'),wallet:typeof import('./wallet.js');
  let uid:string,device:string,provider:string,model:string,version:string;
  beforeAll(async()=>{
    if(!new URL(process.env.V2_TEST_DATABASE_URL!).pathname.startsWith('/bridge_v2_test_'))throw new Error('REFUSE_NON_TEST_DATABASE');
    process.env.DATABASE_URL=process.env.V2_TEST_DATABASE_URL;
    data=await import('@bridge/db');meter=await import('./metering.js');wallet=await import('./wallet.js');
    const [u]=await data.db.insert(data.users).values({email:`receipt-db-${randomUUID()}@example.test`,passwordHash:'fixture'}).returning();uid=u.id;
    const [d]=await data.db.insert(data.devices).values({userId:uid,deviceId:randomUUID(),deviceName:'fixture',platform:'test'}).returning();device=d.id;
    const [p]=await data.db.insert(data.providers).values({code:'OPENAI_B507FEE52916',enabled:true,baseUrl:'https://cdn2.stellaisle.com/v1',name:'Stellar isolated fixture'}).returning();provider=p.id;
    const {encryptSecret}=await import('./security.js');
    await data.db.insert(data.providerCredentials).values({providerId:provider,...encryptSecret('fixture')});
    const [m]=await data.db.insert(data.models).values({providerId:provider,providerModelId:'gpt-6.3-astra',publicId:'fixture/'+randomUUID(),displayName:'fixture'}).returning();model=m.id;
    const [card]=await data.db.insert(data.rateCards).values({providerId:provider,modelId:model,billingPolicy:'MANAGED_USAGE'}).returning();
    const [v]=await data.db.insert(data.rateCardVersions).values({rateCardId:card.id,version:1,status:'ACTIVE',inputRate:'2.6',cachedInputRate:'0.13',outputRate:'13',reasoningRate:'13'}).returning();version=v.id;
    await data.db.transaction(tx=>wallet.applyWalletChange(tx,{userId:uid,points:20000,type:'TEST_GRANT',referenceType:'DIAGNOSTIC',referenceId:uid,idempotencyKey:'receipt-db:'+uid}));
  });
  afterAll(async()=>{await data?.pool.end();});
  const request=()=>meter.createAiRequest({responseId:'resp_'+randomUUID(),userId:uid,deviceId:device,providerId:provider,modelId:model,billingPolicy:'MANAGED_USAGE',rateCardVersionId:version});

  it('fetches a single batch across workers and bills two users by ID',async()=>{
    const {reconcile}=await import('./reconciliation.js');
    const {saveModelMarkup,ensureManagedModelRate}=await import('./managed-pricing.js');
    await saveModelMarkup(model,.0676,0,uid,{pricingMode:'ACTUAL',costMultiplier:1.3});
    const current=await ensureManagedModelRate(provider,model,'gpt-6.3-astra','OPENAI_B507FEE52916');
    expect(current?.pricing).toMatchObject({pricingMode:'ACTUAL',costMultiplier:1.3,revision:1});
    const [u]=await data.db.insert(data.users).values({email:randomUUID()+'@example.test',passwordHash:'fixture'}).returning();
    const [d]=await data.db.insert(data.devices).values({userId:u.id,deviceId:randomUUID(),deviceName:'fixture',platform:'test'}).returning();
    await data.db.transaction(tx=>wallet.applyWalletChange(tx,{userId:u.id,points:500,type:'TEST_GRANT',referenceType:'DIAGNOSTIC',referenceId:u.id,idempotencyKey:'grant:'+u.id}));
    const a=await request(),b=await meter.createAiRequest({responseId:'resp_'+randomUUID(),userId:u.id,deviceId:d.id,providerId:provider,modelId:model,billingPolicy:'MANAGED_USAGE',rateCardVersionId:version});
    for(const r of [a,b])await meter.settleAiRequest(r.id,'COMPLETED',{actual:{multiplier:1.3,supplierId:r.id,revision:1},usage:{inputTokens:10}});
    await saveModelMarkup(model,.0676,1,uid,{pricingMode:'FIXED',costMultiplier:2});
    const rows=[b,a].map((r,i)=>({request_id:r.id,type:2,settled:true,quota:i?247:1000,model_name:'gpt-6.3-astra',created_at:Math.floor(Date.now()/1000)}));
    const fetcher=vi.fn(async()=>Response.json({success:true,data:rows}));
    vi.stubGlobal('fetch',fetcher);
    try {
      await Promise.all([reconcile(),reconcile()]);
      await reconcile();
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect((await wallet.walletSummary(u.id)).balance).toBe(474);
      expect((await wallet.walletSummary(uid)).balance).toBe(19993);
    }finally{vi.unstubAllGlobals();}
  });
  it('reserves concurrently, releases differences and charges exactly once across retries',async()=>{
    const a=await request(),b=await request(),c=await request();
    const reserve=(id:string,supplierId:string)=>meter.settleAiRequest(id,'COMPLETED',{
      usage:{inputTokens:100},actual:{supplierId,multiplier:1.3,revision:1},costAudit:{estimatedCostRmb:.01}
    });
    await Promise.all([reserve(a.id,a.id),reserve(b.id,b.id)]);
    expect(await wallet.walletSummary(uid)).toMatchObject({balance:19733,reserved:260});
    expect((await reserve(c.id,a.id)).billingStatus).toBe('REVIEW');
    const final=(id:string,quota:number)=>meter.settleAiRequest(id,'COMPLETED',{},'ENFORCED',{
      request_id:id,quota,created_at:Math.floor(Date.now()/1000),model_name:'gpt-6.3-astra'
    });
    const results=await Promise.all([final(b.id,10000),final(a.id,247),final(a.id,247)]);
    expect(results.map(r=>r.pointsCharged)).toEqual([260,7,7]);
    expect(await wallet.walletSummary(uid)).toMatchObject({balance:19726,reserved:0});
    expect(await data.db.select().from(data.walletTransactions).where(eq(data.walletTransactions.referenceId,a.id))).toHaveLength(1);
    const [event]=await data.db.select().from(data.usageEvents).where(eq(data.usageEvents.requestId,a.id));
    expect(event.providerCost).toBe('0.00049400');
    expect(event.providerReportedUsage?.bridge_cost_audit).toMatchObject({multiplier:1.3,quota:247});
    const d=await request(),e=await request();
    await reserve(d.id,d.id);await reserve(e.id,e.id);
    expect(await final(d.id,1000000)).toMatchObject({billingStatus:'UNPAID',pointsCharged:19596});
    expect(await wallet.walletSummary(uid)).toMatchObject({balance:0,reserved:130});
    expect(await final(e.id,0)).toMatchObject({pointsCharged:0});
    expect(await wallet.walletSummary(uid)).toMatchObject({balance:130,reserved:0});
  });
});
