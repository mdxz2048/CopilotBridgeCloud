import {PGlite} from '@electric-sql/pglite';
import {drizzle} from 'drizzle-orm/pglite';
import {readdirSync,readFileSync} from 'node:fs';
import {expect,test} from 'vitest';
import * as net from '../src/network.ts';

test('network binding survives invalid confirmations and fails closed on revocation',async()=>{
  const pg=new PGlite();
  try {
    const dir=new URL('../migrations/',import.meta.url);
    for(const file of readdirSync(dir).filter(f=>f.endsWith('.sql')).sort()){
      await pg.exec(readFileSync(new URL(file,dir),'utf8'));
    }
    const db=drizzle(pg);
    const [user]=(await pg.query("insert into users(email,password_hash) values('pilot@example.invalid','fixture') returning id")).rows;
    const [device]=(await pg.query(`insert into devices(user_id,device_id,device_name,platform,public_key_jwk)
      values($1,gen_random_uuid(),'fixture','win','{"kty":"EC","crv":"P-256","x":"fixture","y":"test"}') returning id`,[user.id])).rows;
    const who={deviceId:device.id,userId:user.id,authVersion:0};
    const grant=await net.beginNetworkEnrollment(db,who);
    await expect(net.beginNetworkEnrollment(db,who)).rejects.toThrow('NETWORK_BINDING_EXISTS');
    await net.recordNetworkGrant(db,grant.bindingId,'k1');
    const confirm=(key,challenge=grant.challenge)=>net.confirmNetworkEnrollment(
      db,who,grant.bindingId,challenge,{stableNodeId:'3',controllerKeyId:key});
    await expect(confirm('k2')).rejects.toThrow('NETWORK_CHALLENGE_INVALID');
    await expect(confirm('k1','bad')).rejects.toThrow('NETWORK_CHALLENGE_INVALID');
    await confirm('k1');
    await expect(confirm('k1')).rejects.toThrow('NETWORK_BINDING_INVALID');
    await net.queueInactiveNetworkBindings(db,[user.id]);
    expect((await pg.query('select status from network_bindings')).rows[0].status).toBe('BOUND');
    await pg.exec("update devices set auth_version=auth_version+1; update devices set status='REVOKED'");
    expect((await pg.query('select status from network_bindings')).rows[0].status).toBe('REVOKING');
    expect((await pg.query('select id from network_revocations')).rows).toHaveLength(1);
    expect(await net.finishNetworkRevocation(db,grant.bindingId)).toBe(true);
    expect(await net.finishNetworkRevocation(db,grant.bindingId)).toBe(false);
    await expect(net.beginNetworkEnrollment(db,who)).rejects.toThrow('NETWORK_DEVICE_UNAVAILABLE');
    await pg.exec("update devices set status='ACTIVE'");
    await net.beginNetworkEnrollment(db,{...who,authVersion:1});
    expect(await net.expireNetworkEnrollments(db)).toBe(0);
    await pg.exec("update network_enrollments set created_at=now()-interval '3 minutes',expires_at=now()-interval '1 minute' where consumed_at is null");
    expect(await net.expireNetworkEnrollments(db)).toBe(1);
    expect(await net.expireNetworkEnrollments(db)).toBe(0);
    const [pending]=(await pg.query("select id from network_bindings where status='REVOKING'")).rows;
    await net.finishNetworkRevocation(db,pending.id);
    const removed=await net.beginNetworkEnrollment(db,{...who,authVersion:1});
    await net.queueInactiveNetworkBindings(db,[]);
    await net.queueInactiveNetworkBindings(db,[]);
    expect((await pg.query('select status from network_bindings where id=$1',[removed.bindingId])).rows[0].status).toBe('REVOKING');
    expect((await pg.query('select id from network_revocations where binding_id=$1',[removed.bindingId])).rows).toHaveLength(1);
    await net.finishNetworkRevocation(db,removed.bindingId);
    const disabled=await net.beginNetworkEnrollment(db,{...who,authVersion:1});
    await pg.exec('update devices set network_enabled=false');
    await expect(net.beginNetworkEnrollment(db,{...who,authVersion:1})).rejects.toThrow('NETWORK_DEVICE_UNAVAILABLE');
    await net.queueInactiveNetworkBindings(db,null);
    expect(await net.finishNetworkRevocation(db,disabled.bindingId)).toBe(true);
    expect((await pg.query('select status from devices')).rows[0].status).toBe('ACTIVE');
    await pg.exec('update devices set network_enabled=true');
    await expect(net.beginNetworkEnrollment(db,{...who,authVersion:1})).resolves.toHaveProperty('bindingId');
  } finally {await pg.close()}
},30000);
