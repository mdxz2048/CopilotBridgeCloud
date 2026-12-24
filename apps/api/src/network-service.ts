// Deployed alongside the production API sources in apps/api/src. No public admin API.
import Fastify,{type FastifyRequest} from 'fastify';
import {request} from 'node:https';
import {readFileSync} from 'node:fs';
import {and,eq,ne,lte,sql,isNull} from 'drizzle-orm';
import {db,users,devices,networkBindings as bindings,networkRevocations as jobs,
  beginNetworkEnrollment,recordNetworkGrant,confirmNetworkEnrollment,
  expireNetworkEnrollments,queueInactiveNetworkBindings,queueNetworkRevocation,finishNetworkRevocation} from '@bridge/db';
import {actor} from './core.js';
import {captureDeviceBody} from './device-proof.js';
import {readAccess} from './security.js';

const api=Fastify({logger:false,bodyLimit:4096,trustProxy:(_addr,hop)=>hop===0,requestTimeout:15000});
api.addHook('onRequest',async req=>{
  // Both mTLS listeners represent the same public signing origin.
  req.headers.host='ai.mddxz.top';
  req.headers['x-forwarded-host']='ai.mddxz.top';
  req.headers['x-forwarded-proto']='https';
});
captureDeviceBody(api);
const tls={cert:readFileSync('/run/control/mac.crt'),key:readFileSync('/run/control/mac.key'),
  ca:readFileSync('/run/control/broker-ca.crt'),servername:'broker.bridge.internal',minVersion:'TLSv1.3' as const};
function broker(action:'issue'|'verify'|'revoke',binding:string,node?:string){
  const data=JSON.stringify({binding,node});
  return new Promise<{id?:string;key?:string;ok?:boolean}>((resolve,reject)=>{
    const req=request({...tls,host:process.env.BROKER_ADDR,port:9445,path:'/'+action,method:'POST',
      agent:false,signal:AbortSignal.timeout(12000),headers:{'content-length':Buffer.byteLength(data)}},res=>{
      let s='';res.on('data',b=>{s+=b;if(s.length>4096)req.destroy(Error('limit'))});
      res.on('error',reject);
      res.on('end',()=>{try{if(res.statusCode!==200)throw Error('broker');resolve(JSON.parse(s))}catch(e){reject(e)}});
    });
    req.on('error',reject);req.end(data);
  });
}
const enabled=process.env.NETWORK_ENABLED==='1';
const pilotRaw=(process.env.NETWORK_PILOT_USERS??'*').split(',').map(id=>id.trim()).filter(Boolean);
const pilotAll=pilotRaw.includes('*');
const pilotUsers=pilotAll?[]:pilotRaw;
if(pilotUsers.some(id=>!(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i).test(id)))throw Error('Invalid NETWORK_PILOT_USERS');
const pilotAllowed=(userId:string)=>pilotAll||pilotUsers.includes(userId);
async function identity(req:FastifyRequest){
  const {user,device}=await actor(req,true);
  if(!device)throw Error('Missing device');
  return {deviceId:device.id,userId:user.id,authVersion:device.authVersion,networkEnabled:device.networkEnabled};
}
api.setErrorHandler((err,_req,reply)=>{
  const failure=err instanceof Error?err as Error & {statusCode?:number;status?:number;code?:string}:undefined;
  const code=failure?.statusCode??failure?.status??503;
  console.warn('network_request_failed',failure?.name,failure?.code?.toString().slice(0,32));
  reply.code(code>=400&&code<500?code:503).send({error:'NETWORK_UNAVAILABLE'});
});
api.get('/ready',async()=>{await db.execute(sql`select 1 from network_bindings limit 1`);return {ok:true}});
const busy=new Set<string>();
async function revoke(binding:string){
  if(busy.has(binding))return false;
  busy.add(binding);
  try{
    if(!(await broker('revoke',binding)).ok)throw Error('revoke');
    await finishNetworkRevocation(db,binding);
    return true;
  }finally{busy.delete(binding)}
}
const enrolling=new Set<string>();
api.post('/api/v1/network/enroll',async(req,reply)=>{
  reply.header('cache-control','no-store');
  const who=await identity(req);
  if(!enabled||!pilotAllowed(who.userId)||!who.networkEnabled)return reply.code(403).send();
  if(enrolling.has(who.deviceId))return reply.code(409).send();
  enrolling.add(who.deviceId);
  try{
    const [prev]=await db.select().from(bindings).where(and(eq(bindings.deviceId,who.deviceId),ne(bindings.status,'REVOKED')));
    if(prev){
      if(Date.now()-prev.createdAt.getTime()<20000)return reply.code(429).send();
      await db.transaction(tx=>queueNetworkRevocation(tx,who.deviceId));
      if(!await revoke(prev.id))return reply.code(409).send();
    }
    const ticket=await beginNetworkEnrollment(db,who);
    try{
      const grant=await db.transaction(async tx=>{
        // Serialize grant creation with removal so the worker can revoke every issued key.
        const [pending]=await tx.select({id:bindings.id}).from(bindings)
          .where(and(eq(bindings.id,ticket.bindingId),eq(bindings.status,'ENROLLING'))).for('update');
        if(!pending)throw Error('Enrollment cancelled');
        const grant=await broker('issue',ticket.bindingId);
        if(!grant.id||!grant.key)throw Error('empty grant');
        await recordNetworkGrant(tx,ticket.bindingId,grant.id);
        return grant;
      });
      return {bindingId:ticket.bindingId,challenge:ticket.challenge,key:grant.key,
        gateway:process.env.GATEWAY_IP,gatewayId:process.env.GATEWAY_ID};
    }catch(e){
      await db.transaction(tx=>queueNetworkRevocation(tx,who.deviceId));
      throw e;
    }
  }finally{enrolling.delete(who.deviceId)}
});
api.post('/api/v1/network/confirm',async(req,reply)=>{
  const who=await identity(req);
  if(!enabled||!pilotAllowed(who.userId)||!who.networkEnabled)return reply.code(403).send();
  const node=req.headers['x-bridge-node'];
  const body=req.body as {bindingId:string;challenge:string};
  if(typeof node!=='string'||!/^\d+$/.test(node)||typeof body?.bindingId!=='string'||typeof body.challenge!=='string')return reply.code(400).send();
  const [row]=await db.select({id:bindings.id}).from(bindings).where(and(eq(bindings.id,body.bindingId),
    eq(bindings.status,'ENROLLING'),eq(bindings.deviceId,who.deviceId)));
  if(!row)return reply.code(403).send();
  const check=await broker('verify',row.id,node);
  if(!check.ok||!check.id)return reply.code(403).send();
  await confirmNetworkEnrollment(db,who,row.id,body.challenge,{stableNodeId:node,controllerKeyId:check.id});
  return reply.code(204).send();
});
// Only Caddy's mTLS listener can route a client request to this check.
// DPoP is consumed by the existing business API, not by this preflight.
api.get('/internal/authorize',async(req,reply)=>{
  const token=req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
  const node=req.headers['x-bridge-node'],uuid=req.headers['x-device-id'];
  const denied=()=>reply.header('x-bridge-network-status','binding-rejected').code(403).send();
  if(!enabled||!token||typeof node!=='string'||typeof uuid!=='string')return denied();
  let auth;
  try{auth=await readAccess(token)}catch{return reply.code(401).send({error:{code:'TOKEN_EXPIRED',message:'Access token expired.'}})}
  if(!auth.deviceId||!pilotAllowed(auth.userId))return denied();
  const [row]=await db.select({id:bindings.id}).from(bindings)
    .innerJoin(devices,eq(bindings.deviceId,devices.id)).innerJoin(users,eq(devices.userId,users.id))
    .where(and(eq(bindings.status,'BOUND'),eq(bindings.stableNodeId,node),eq(devices.id,auth.deviceId),
      eq(devices.deviceId,uuid),eq(devices.userId,auth.userId),eq(users.status,'ACTIVE'),eq(devices.status,'ACTIVE'),
      eq(devices.networkEnabled,true),eq(bindings.authVersion,devices.authVersion),
      eq(devices.authVersion,auth.deviceVersion??0)));
  return row?reply.code(204).send():denied();
});
api.post('/api/v1/network/revoke',async(req,reply)=>{
  const who=await identity(req);
  const id=(req.body as {bindingId?:string})?.bindingId;
  if(!id)return reply.code(400).send();
  await db.transaction(async tx=>{
    const [match]=await tx.select().from(bindings).where(and(eq(bindings.id,id),eq(bindings.deviceId,who.deviceId),ne(bindings.status,'REVOKED'))).for('update');
    if(match)await queueNetworkRevocation(tx,who.deviceId);
  });
  return reply.code(204).send();
});
async function sweep(){
  try{
    await expireNetworkEnrollments(db);
    await queueInactiveNetworkBindings(db,enabled?(pilotAll?null:pilotUsers):[]);
    const due=await db.select().from(jobs).where(and(isNull(jobs.completedAt),lte(jobs.nextAttemptAt,new Date())))
      .orderBy(jobs.nextAttemptAt).limit(20);
    for(const job of due){
      try{await revoke(job.bindingId)}catch{
        await db.update(jobs).set({attempts:job.attempts+1,nextAttemptAt:new Date(Date.now()+Math.min(300000,10000*2**job.attempts))}).where(eq(jobs.id,job.id));
      }
    }
  }catch{console.warn('sweep_failed')}
  finally{setTimeout(sweep,15000).unref()}
}
await api.listen({host:'0.0.0.0',port:3002});
void sweep();
