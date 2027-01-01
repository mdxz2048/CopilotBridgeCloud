import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { eq } from 'drizzle-orm';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

describe.skipIf(!process.env.V2_TEST_DATABASE_URL)('Responses upload device proof', () => {
  const key = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = key.publicKey.export({ format: 'jwk' }) as { kty: 'EC'; crv: 'P-256'; x: string; y: string };
  const digest = (value: string) => createHash('sha256').update(value).digest('base64url');
  const body = '{"model":"fixture","input":"upload"}';
  let app: Awaited<ReturnType<typeof import('./server.js').createServer>>;
  let data: typeof import('@bridge/db');
  let origin: string;
  let token: string;
  let deviceId: string;

  beforeAll(async () => {
    const url = process.env.V2_TEST_DATABASE_URL!;
    if (!new URL(url).pathname.startsWith('/bridge_v2_test_')) throw new Error('REFUSE_NON_TEST_DATABASE');
    Object.assign(process.env, {
      DATABASE_URL: url, PUBLIC_BASE_URL: 'http://127.0.0.1:3001', LOG_LEVEL: 'silent',
      ACCESS_SECRET: 'a'.repeat(64), REFRESH_TOKEN_PEPPER: 'b'.repeat(64), PROVIDER_MASTER_KEY: 'c'.repeat(64),
    });
    data = await import('@bridge/db');
    const [user] = await data.db.insert(data.users).values({
      email: `upload-${randomUUID()}@example.test`, passwordHash: 'synthetic',
    }).returning();
    const [device] = await data.db.insert(data.devices).values({
      userId: user.id, deviceId: randomUUID(), deviceName: 'Upload test', platform: 'Windows',
      appVersion: '999.0.0', publicKeyJwk: jwk,
    }).returning();
    deviceId = device.deviceId;
    token = await (await import('./security.js')).issueAccess(user.id, device.id);
    app = await (await import('./server.js')).createServer();
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
  });

  afterAll(async () => {
    await app?.close();
    await data?.pool.end();
  });

  async function signedHeaders(iat: number, jti = randomUUID()) {
    const dpop = await new SignJWT({
      htm: 'POST', htu: `${origin}/v1/responses`, iat, jti, ath: digest(token), bth: digest(body),
    }).setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk }).sign(key.privateKey);
    return { authorization: `Bearer ${token}`, 'x-device-id': deviceId, 'content-type': 'application/json', dpop };
  }

  it('authenticates headers before a slow upload and validates the completed request', async () => {
    const iat = Math.floor(Date.now() / 1000) - 56;
    const jti = randomUUID();
    const headers = await signedHeaders(iat, jti);
    const pending = request(`${origin}/v1/responses`, {
      method: 'POST', headers: { ...headers, 'content-length': Buffer.byteLength(body) },
    });
    const response = new Promise<{ status?: number; code: string }>((resolve, reject) => {
      pending.on('error', reject);
      pending.on('response', async reply => {
        try {
          const chunks = [];
          for await (const chunk of reply) chunks.push(chunk);
          resolve({ status: reply.statusCode, code: JSON.parse(Buffer.concat(chunks).toString()).error.code });
        } catch (error) { reject(error); }
      });
    });
    try {
      pending.flushHeaders();
      await vi.waitFor(async () => {
        const [claim] = await data.db.select().from(data.deviceProofs).where(eq(data.deviceProofs.jti, jti));
        expect(claim).toBeDefined();
      }, { timeout: 3000 });
      const duplicate = await fetch(`${origin}/v1/responses`, { method: 'POST', headers, body });
      expect(duplicate.status).toBe(401);
      expect((await duplicate.json()).error.code).toBe('DEVICE_PROOF_REPLAYED');
      await sleep(Math.max(0, (iat + 61) * 1000 - Date.now()));
      pending.end(body);
      // The request reaches the gateway's normal validation without calling a model.
      await expect(response).resolves.toEqual({ status: 400, code: 'CLIENT_THREAD_ID_REQUIRED' });
    } finally {
      pending.destroy();
      await response.catch(() => {});
    }
  }, 12_000);

  it('rejects stale headers and a body that differs from its signed digest', async () => {
    const now = Math.floor(Date.now() / 1000);
    const stale = await fetch(`${origin}/v1/responses`, { method: 'POST', headers: await signedHeaders(now - 65), body });
    expect(stale.status).toBe(401);
    expect((await stale.json()).error.code).toBe('DEVICE_PROOF_INVALID');

    const mismatched = await fetch(`${origin}/v1/responses`, {
      method: 'POST', headers: await signedHeaders(now), body: '{"model":"fixture","input":"mismatch"}',
    });
    expect(mismatched.status).toBe(401);
    expect((await mismatched.json()).error.code).toBe('DEVICE_PROOF_INVALID');
  });
});
