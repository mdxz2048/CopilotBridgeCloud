// Run inside the production API container with operator-supplied fixture credentials.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

const { action, email, password, model } = JSON.parse(readFileSync(0, 'utf8'));
if (!/^tsnet-[0-9a-f-]{36}@example\.test$/.test(email) || !['create', 'close'].includes(action)) {
  throw new Error('Expected a dedicated tsnet fixture');
}
const { Client } = createRequire('/workspace/packages/db/package.json')('pg');
const { hash, argon2id } = createRequire('/workspace/apps/api/package.json')('argon2');
const db = new Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
try {
  await db.query('begin');
  if (action === 'create') {
    if (typeof password !== 'string' || password.length < 32) throw new Error('Fixture password too short');
    const id = randomUUID();
    const { rows: [plan] } = await db.query("select id from plans where code='PAYG' and enabled=true");
    const { rows: [selected] } = await db.query(`select m.id from models m join providers p on p.id=m.provider_id
      where m.public_id=$1 and m.enabled and p.enabled and lower(p.code) <> 'mock'`, [model]);
    if (!plan || !selected) throw new Error('PAYG or selected model unavailable');
    await db.query('insert into users(id,email,password_hash) values($1,$2,$3)', [id, email, await hash(password, { type: argon2id })]);
    await db.query(`insert into subscriptions(user_id,plan_id,status,started_at,current_period_start,current_period_end)
      values($1,$2,'ACTIVE',now(),now(),now()+interval '1 hour')`, [id, plan.id]);
    await db.query("insert into user_model_access(user_id,model_id,access) values($1,$2,'ALLOW')", [id, selected.id]);
    const { rows: [wallet] } = await db.query('insert into wallets(user_id,balance) values($1,20000) returning id', [id]);
    const { rows: [grant] } = await db.query(`insert into wallet_transactions(wallet_id,type,points,balance_after,
      reference_type,reference_id,idempotency_key,metadata) values($1,'TEST_GRANT',20000,20000,'DIAGNOSTIC',$2,$2,
      '{"purpose":"tsnet acceptance"}') returning id`, [wallet.id, id]);
    await db.query(`insert into wallet_lots(wallet_id,source_transaction_id,granted_points,remaining_points,expires_at)
      values($1,$2,20000,20000,now()+interval '1 hour')`, [wallet.id, grant.id]);
    await db.query(`insert into audit_logs(actor_id,action,target_type,target_id,metadata)
      values($1::uuid,'INTERNAL_DIAGNOSTIC_CREATED','USER',$1::text,'{"purpose":"tsnet acceptance"}')`, [id]);
    await db.query('commit');
    console.log(JSON.stringify({ fixture: id, model }));
  } else {
    const { rows: [fixture] } = await db.query(`select u.id from users u join audit_logs a on a.target_id=u.id::text
      where u.email=$1 and a.action='INTERNAL_DIAGNOSTIC_CREATED' and a.metadata->>'purpose'='tsnet acceptance'
      for update of u`, [email]);
    if (!fixture) throw new Error('Fixture does not exist');
    const { id } = fixture;
    await db.query("update users set status='DELETED' where id=$1", [id]);
    await db.query("update devices set status='REVOKED',auth_version=auth_version+1 where user_id=$1 and status<>'REVOKED'", [id]);
    await db.query('update refresh_tokens set revoked_at=now() where user_id=$1 and revoked_at is null', [id]);
    await db.query('delete from model_sessions where user_id=$1', [id]);
    await db.query(`insert into network_revocations(binding_id)
      select b.id from network_bindings b join devices d on d.id=b.device_id
      where d.user_id=$1 and b.status in ('BOUND','ENROLLING','REVOKING') on conflict do nothing`, [id]);
    await db.query(`update network_bindings b set status='REVOKING',updated_at=now() from devices d
      where d.id=b.device_id and d.user_id=$1 and b.status in ('BOUND','ENROLLING')`, [id]);
    await db.query(`insert into audit_logs(actor_id,action,target_type,target_id,metadata)
      values($1::uuid,'INTERNAL_DIAGNOSTIC_COMPLETED','USER',$1::text,'{"purpose":"tsnet acceptance"}')`, [id]);
    await db.query('commit');
    const { rows: usage } = await db.query(`select request_id,billing_status,points_charged
      from usage_events where user_id=$1 order by created_at`, [id]);
    const { rows: bindings } = await db.query(`select b.status,count(*)::int from network_bindings b
      join devices d on d.id=b.device_id where d.user_id=$1 group by b.status`, [id]);
    console.log(JSON.stringify({ fixture: id, closed: true, usage, bindings }));
  }
} catch (error) {
  await db.query('rollback');
  throw error;
} finally {
  await db.end();
}
