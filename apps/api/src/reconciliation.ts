import {costReservations as jobs,db,providers,systemSettings} from '@bridge/db';
import {and,eq,lt,sql} from 'drizzle-orm';
import {upstreamBalance} from './money-policy.js';
import {providerFor,OpenAIProvider,isDeepSeekProvider} from './provider.js';
import {indexReceipts,pollSeconds,STELLAR_PROVIDER} from './supplier-receipts.js';
import {settleAiRequest} from './metering.js';

// One lease per supplier across API replicas. No network calls inside a database transaction.
async function claim(key:string){
  return db.transaction(async tx=>{
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key},0))`);
    const [row]=await tx.select().from(systemSettings).where(eq(systemSettings.key,key));
    const prev=row?.value as {until:number;failures:number}|undefined;
    if(prev&&prev.until>Date.now())return null;
    const value={until:Date.now()+90000,failures:prev?.failures??0};
    await tx.insert(systemSettings).values({key,value}).onConflictDoUpdate({target:systemSettings.key,set:{value,updatedAt:new Date()}});
    return value;
  });
}

export async function reconcile(){
  // Keep unresolved evidence for review, but never freeze a balance indefinitely.
  await db.update(jobs).set({held:0,state:'REVIEW',updatedAt:new Date()})
    .where(and(eq(jobs.state,'PENDING'),lt(jobs.createdAt,new Date(Date.now()-1800000))));
  const groups=await db.select({providerId:jobs.providerId,count:sql<number>`count(*)::int`})
    .from(jobs).where(eq(jobs.state,'PENDING')).groupBy(jobs.providerId);
  for(const {providerId,count} of groups){
    const key='receipt_poll:'+providerId;
    const lease=await claim(key);
    if(!lease)continue;
    let failures=lease.failures;
    try{
      const [provider]=await db.select().from(providers).where(eq(providers.id,providerId));
      if(provider.code!==STELLAR_PROVIDER)throw Error('UNSUPPORTED');
      const adapter=await providerFor(providerId,provider.code);
      if(!(adapter instanceof OpenAIProvider))throw Error('UNSUPPORTED');
      const batch=await db.select({id:jobs.requestId,supplierId:jobs.supplierId}).from(jobs)
        .where(and(eq(jobs.providerId,providerId),eq(jobs.state,'PENDING'))).orderBy(jobs.createdAt);
      const receipts=indexReceipts(await adapter.receipts());
      let settled=0;
      for(const item of batch){
        const receipt=item.supplierId&&receipts.get(item.supplierId);
        if(!receipt)continue;
        try{
          await settleAiRequest(item.id,'COMPLETED',{},'ENFORCED',receipt);
          settled++;
        }catch{console.warn('Receipt settlement deferred',item.id);}
      }
      failures=settled?0:failures+1;
    }catch{failures++;console.warn('Receipt batch deferred',providerId);}
    const value={failures,until:Date.now()+pollSeconds(count,failures)*1000};
    await db.update(systemSettings).set({value,updatedAt:new Date()})
      .where(and(eq(systemSettings.key,key),sql`${systemSettings.value}->>'until'=${String(lease.until)}`));
  }
}

export function startReconciliation(){
  let active:Promise<void>|undefined;
  const timer=setInterval(()=>{
    if(!active)active=reconcile().catch(()=>console.warn('Receipt worker deferred')).finally(()=>{active=undefined;});
  },5000);
  const monitor=setInterval(async()=>{
    try{
      const enabled=await db.select({id:providers.id,code:providers.code}).from(providers).where(eq(providers.enabled,true));
      await Promise.allSettled(enabled.filter(p=>isDeepSeekProvider(p.code)||p.code===STELLAR_PROVIDER)
        .map(p=>upstreamBalance(p.id,p.code)));
    }catch{console.warn('Balance refresh deferred');}
  },300000);
  timer.unref();monitor.unref();
  return async()=>{clearInterval(monitor);clearInterval(timer);await active;};
}
