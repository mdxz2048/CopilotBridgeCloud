import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import { compactVerify, importJWK } from 'jose';
import { db, deviceProofs } from '@bridge/db';
import { lt } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError } from './errors.js';

type DeviceKey = { kty: 'EC'; crv: 'P-256'; x: string; y: string };
type DeviceIdentity = { id: string; authVersion: number };
type Proof = { htm: string; htu: string; iat: number; jti: string; ath: string; bth: string };
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('base64url');
const invalid = (req: FastifyRequest, reason: string, clockSkewSeconds?: number) => {
  req.log.warn({event:'device_proof_rejected',reason,...(clockSkewSeconds===undefined?{}:{clockSkewSeconds})},'device proof rejected');
  return new ApiError(401, 'DEVICE_PROOF_INVALID', '设备请求校验未通过，请重试；若持续出现，请发邮件至 zhipeng2048@gmail.com 联系管理员。');
};
const hash = /^[A-Za-z0-9_-]{43}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const bodies = new WeakMap<FastifyRequest, string>();
const uploads = new WeakMap<FastifyRequest, { device: DeviceIdentity; bodyHash: string; deadline: number }>();
const uploadTimeoutMs = 10 * 60_000;
const uploadTimeout = () => new ApiError(408, 'REQUEST_TIMEOUT', '请求正文上传超时，请重试。');
let nextProofCleanup = 0;

export function captureDeviceBody(app: FastifyInstance) {
  app.addHook('preParsing', (req, _reply, payload, done) => {
    const upload = uploads.get(req);
    const hasher = createHash('sha256');
    const stream = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        hasher.update(chunk);
        stream.receivedEncodedLength += chunk.length;
        callback(null, chunk);
      },
      flush(callback) {
        if (upload && performance.now() >= upload.deadline) return callback(uploadTimeout());
        bodies.set(req, hasher.digest('base64url'));
        callback();
      },
    }) as Transform & { receivedEncodedLength: number };
    stream.receivedEncodedLength = 0;
    if (upload) {
      const timer = setTimeout(() => stream.destroy(uploadTimeout()), Math.max(0, upload.deadline - performance.now()));
      timer.unref();
      stream.once('close', () => clearTimeout(timer));
    }
    payload.on('error', error => stream.destroy(error));
    payload.pipe(stream);
    done(null, stream);
  });
}

async function verifyDeviceProofHeaders(req: FastifyRequest, jwk: DeviceKey | null, token: string): Promise<Proof> {
  if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !hash.test(jwk.x) || !hash.test(jwk.y)) throw invalid(req,'DEVICE_KEY_INVALID');
  const compact = req.headers.dpop;
  if (typeof compact !== 'string' || compact.length > 4096 || compact.split('.').length !== 3) throw invalid(req,'PROOF_FORMAT_INVALID');
  try {
    const { payload, protectedHeader } = await compactVerify(compact, await importJWK(jwk, 'ES256'), { algorithms: ['ES256'] });
    if (protectedHeader.typ !== 'dpop+jwt' || protectedHeader.alg !== 'ES256'
      || !protectedHeader.jwk || Object.keys(protectedHeader.jwk).sort().join(',') !== 'crv,kty,x,y'
      || protectedHeader.jwk.kty !== jwk.kty || protectedHeader.jwk.crv !== jwk.crv
      || protectedHeader.jwk.x !== jwk.x || protectedHeader.jwk.y !== jwk.y) throw invalid(req,'PROOF_KEY_MISMATCH');
    const proof = JSON.parse(Buffer.from(payload).toString('utf8')) as Proof;
    const htu = new URL(req.raw.url ?? req.url, `${req.protocol}://${req.host}`);
    if (!proof || Object.keys(proof).sort().join(',') !== 'ath,bth,htm,htu,iat,jti'
      || typeof proof.iat !== 'number' || !Number.isSafeInteger(proof.iat)
      || typeof proof.jti !== 'string' || !uuid.test(proof.jti)) throw invalid(req,'CLAIMS_INVALID');
    const skew=Math.floor(Date.now()/1000)-proof.iat;
    if(Math.abs(skew)>60)throw invalid(req,'PROOF_TIME_INVALID',skew);
    if(proof.htm!==req.method||proof.htu!==`${htu.origin}${htu.pathname}`)throw invalid(req,'TARGET_MISMATCH');
    if(proof.ath!==digest(token))throw invalid(req,'TOKEN_HASH_MISMATCH');
    return proof;
  } catch (error) {
    if(error instanceof ApiError)throw error;
    throw invalid(req,'SIGNATURE_OR_ENCODING_INVALID');
  }
}

function verifyDeviceBody(req: FastifyRequest, expectedHash: string, requiresCapturedBody: boolean) {
  const bodyHash = bodies.get(req) ?? (!requiresCapturedBody && req.body === undefined ? digest('') : undefined);
  if (bodyHash === undefined) throw invalid(req, 'BODY_NOT_CAPTURED');
  if (expectedHash !== bodyHash) throw invalid(req, 'BODY_HASH_MISMATCH');
}

export async function verifyDeviceProof(req: FastifyRequest, jwk: DeviceKey | null, token: string): Promise<string> {
  const proof = await verifyDeviceProofHeaders(req, jwk, token);
  verifyDeviceBody(req, proof.bth, false);
  return proof.jti;
}

export async function beginDeviceProofUpload(req: FastifyRequest, device: DeviceIdentity, jwk: DeviceKey | null, token: string) {
  const deadline = performance.now() + uploadTimeoutMs;
  const proof = await verifyDeviceProofHeaders(req, jwk, token);
  // Reserve this proof before reading the upload so a concurrent copy cannot be accepted.
  await claimDeviceProof(device.id, proof.jti);
  uploads.set(req, { device, bodyHash: proof.bth, deadline });
}

export function finishDeviceProofUpload(req: FastifyRequest, device: DeviceIdentity): boolean {
  const upload = uploads.get(req);
  if (!upload) return false;
  if (upload.device.id !== device.id || upload.device.authVersion !== device.authVersion) {
    throw invalid(req, 'PROOF_KEY_MISMATCH');
  }
  verifyDeviceBody(req, upload.bodyHash, true);
  return true;
}

export async function claimDeviceProof(deviceId: string, jti: string) {
  await db.transaction(async tx => {
    if (Date.now() >= nextProofCleanup) {
      await tx.delete(deviceProofs).where(lt(deviceProofs.createdAt, new Date(Date.now() - 10 * 60_000)));
      nextProofCleanup = Date.now() + 60_000;
    }
    const [claimed] = await tx.insert(deviceProofs).values({ deviceId, jti }).onConflictDoNothing().returning({ id: deviceProofs.id });
    if (!claimed) throw new ApiError(401, 'DEVICE_PROOF_REPLAYED');
  });
}
