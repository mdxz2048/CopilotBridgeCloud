import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import Fastify from 'fastify';
import { expect, test, vi } from 'vitest';
import { db } from '@bridge/db';
import { registerNetworkRoute } from './network-route.js';

vi.mock('./core.js', () => ({
  actor: async () => ({ device: { id: '00000000-0000-0000-0000-000000000001' } }),
}));

test('archive keeps deduplicated attempts beyond the last three and rejects raw endpoints', async () => {
  const pg = new PGlite();
  const app = Fastify();
  const local = drizzle(pg);
  // The handler only awaits completion. PGlite and node-postgres return different metadata.
  const executor: { execute: (query: Parameters<typeof db.execute>[0]) => PromiseLike<unknown> } = db;
  const execute = vi.spyOn(executor, 'execute').mockImplementation(query => local.execute(query));
  try {
    await pg.exec(`create table devices(id uuid primary key);
      insert into devices values ('00000000-0000-0000-0000-000000000001');
      create table network_route_status(device_id uuid);`);
    await pg.exec(readFileSync('../../packages/db/migrations/0024_network_attempts.sql','utf8'));
    await pg.exec(readFileSync('../../ops/network/diagnostics/history.sql','utf8'));
    registerNetworkRoute(app);
    const now = Date.now();
    const sample = { mode: 'relay', latencyMs: 500, discovery: 'derp', measuredAt: now };
    const details = { startedAt: now - 500, ready: true, restun: 'requested', pingMs: 465,
      retryAt: now + 5000, network: { checkedAt: now, udp: true, ipv6: false, mapping: 'varies', regionMs: { '956v4': 21 } } };
    const send = (payload: object[]) => app.inject({method:'POST',url:'/api/v1/network/attempts',payload});
    expect((await send([sample])).statusCode).toBe(204);
    for (const offset of [1, 2, 3, 3]) {
      const res = await send([{...sample, measuredAt:now+offset, details}]);
      expect(res.statusCode,res.body).toBe(204);
    }
    expect((await send([{...sample,details:{...details,ip:'192.0.2.1'}}])).statusCode).toBeGreaterThanOrEqual(400);
    expect((await pg.query('select payload from network_diagnostics.events order by measured_at')).rows).toHaveLength(4);
    const result = await pg.query<{attempts:unknown[]}>('select attempts from network_attempt_history');
    expect(result.rows[0].attempts).toHaveLength(3);
    expect(result.rows[0].attempts[0]).toMatchObject({details});
  } finally {
    execute.mockRestore();
    await app.close();
    await pg.close();
  }
});
