import type { FastifyInstance } from 'fastify';
import { db, networkAttemptHistory, networkRouteStatus } from '@bridge/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { actor, ApiError } from './core.js';

// A device's helper reports its most recent measured transport route. One row per device; older measurements are ignored.
const RouteSchema = z.object({
  mode: z.enum(['direct', 'relay', 'https']),
  latencyMs: z.number().int().min(0).max(600000).nullable().optional(),
  measuredAt: z.number().int().positive(),
}).strict();

const AttemptSchema = z.object({
  measuredAt: z.number().int().positive(),
  mode: z.enum(['direct', 'relay', 'https']),
  latencyMs: z.number().int().min(0).max(600000).nullable(),
  discovery: z.enum(['direct', 'derp', 'peer_relay', 'timeout', 'no_response']),
  details: z.object({
    startedAt: z.number().int().positive(),
    ready: z.boolean(),
    restun: z.enum(['requested', 'error', 'skipped']),
    pingMs: z.number().int().nonnegative().max(600000),
    retryAt: z.number().int().nonnegative(),
    network: z.object({
      checkedAt: z.number().int().positive(),
      udp: z.boolean(),
      ipv6: z.boolean(),
      mapping: z.enum(['varies', 'stable', 'unknown']),
      regionMs: z.record(z.string().regex(/^9[0-9]{2}v[46]$/), z.number().int().min(0).max(60000)),
    }).strict().optional(),
  }).strict().optional(),
}).strict().refine(attempt => (attempt.latencyMs === null) === (attempt.mode === 'https'));

export function registerNetworkRoute(app: FastifyInstance) {
  app.post('/api/v1/network/attempts', async (req, reply) => {
    const a = await actor(req, true);
    if (!a.device) throw new ApiError(401, 'DEVICE_PROOF_INVALID');
    const body = z.array(AttemptSchema).min(1).max(3).parse(req.body);
    const now = Date.now();
    const attempts = [...new Map(body.filter(attempt => Math.abs(now - attempt.measuredAt) <= 10 * 60_000)
      .map(attempt => [attempt.measuredAt, attempt])).values()].sort((left, right) => right.measuredAt - left.measuredAt);
    if (!attempts.length) return reply.code(204).send();
    await db.execute(sql`
      insert into ${networkAttemptHistory} (device_id, attempts)
      values (${a.device.id}, ${JSON.stringify(attempts)}::jsonb)
      on conflict (device_id) do update set attempts = (
        select jsonb_agg(attempt order by (attempt->>'measuredAt')::bigint desc)
        from (
          select distinct on ((attempt->>'measuredAt')::bigint) attempt
          from jsonb_array_elements(${networkAttemptHistory.attempts} || excluded.attempts) with ordinality as samples(attempt, position)
          order by (attempt->>'measuredAt')::bigint desc, position
          limit 3
        ) recent
      )
    `);
    return reply.code(204).send();
  });

  app.post('/api/v1/network/route', async (req, reply) => {
    const a = await actor(req, true);
    if (!a.device) throw new ApiError(401, 'DEVICE_PROOF_INVALID');
    const body = RouteSchema.parse(req.body);
    const now = Date.now();
    if (Math.abs(now - body.measuredAt) > 10 * 60_000) throw new ApiError(400, 'VALIDATION_ERROR', '链路测量时间超出允许范围。');
    const latency = body.mode === 'https' ? null : body.latencyMs ?? null;
    if (body.mode !== 'https' && latency === null) throw new ApiError(400, 'VALIDATION_ERROR', '缺少延迟。');
    await db.execute(sql`insert into ${networkRouteStatus} (device_id, user_id, mode, latency_ms, measured_at, reported_at)
      values (${a.device.id}, ${a.user.id}, ${body.mode}, ${latency}, ${new Date(body.measuredAt)}, now())
      on conflict (device_id) do update set user_id = excluded.user_id, mode = excluded.mode, latency_ms = excluded.latency_ms,
        measured_at = excluded.measured_at, reported_at = now()
      where ${networkRouteStatus.measuredAt} <= excluded.measured_at`);
    return reply.code(204).send();
  });
}
