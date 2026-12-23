import type { FastifyInstance } from 'fastify';
import { db, networkRouteStatus } from '@bridge/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { actor, ApiError } from './core.js';

// A device's helper reports its most recent measured transport route. One row per device; older measurements are ignored.
const RouteSchema = z.object({
  mode: z.enum(['direct', 'relay', 'https']),
  latencyMs: z.number().int().min(0).max(600000).nullable().optional(),
  measuredAt: z.number().int().positive(),
}).strict();

export function registerNetworkRoute(app: FastifyInstance) {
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
