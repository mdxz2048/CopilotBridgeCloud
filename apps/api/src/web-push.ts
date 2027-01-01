import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  hkdfSync,
  randomBytes,
  sign,
  type KeyObject,
} from 'node:crypto';

export type VapidConfig = {
  publicKey: string;
  privateKey: string;
  subject: string;
};

export type PushSubscriptionInput = {
  endpoint: string;
  p256dh: string;
  auth: string;
};

export type PushResult =
  | { ok: true; status: number }
  | { ok: false; gone: boolean; status: number; detail: string };

const b64u = (buf: Buffer | Uint8Array) => Buffer.from(buf).toString('base64url');

function fromB64u(value: string) {
  return Buffer.from(value, 'base64url');
}

function publicKeyFromRaw(raw: Buffer): KeyObject {
  if (raw.length !== 65 || raw[0] !== 0x04) throw new Error('INVALID_P256_PUBLIC_KEY');
  return createPublicKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: b64u(raw.subarray(1, 33)),
      y: b64u(raw.subarray(33, 65)),
    },
    format: 'jwk',
  });
}

function privateKeyFromRaw(rawPrivate: Buffer, rawPublic: Buffer): KeyObject {
  if (rawPrivate.length !== 32) throw new Error('INVALID_P256_PRIVATE_KEY');
  if (rawPublic.length !== 65 || rawPublic[0] !== 0x04) throw new Error('INVALID_P256_PUBLIC_KEY');
  return createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: b64u(rawPublic.subarray(1, 33)),
      y: b64u(rawPublic.subarray(33, 65)),
      d: b64u(rawPrivate),
    },
    format: 'jwk',
  });
}

export function generateVapidKeys() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    publicKey: b64u(ecdh.getPublicKey()),
    privateKey: b64u(ecdh.getPrivateKey()),
  };
}

export function isAllowedPushEndpoint(endpoint: string) {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    if (!host || !host.includes('.')) return false;
    if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(':')) return false;
    return endpoint.length <= 2048;
  } catch {
    return false;
  }
}

export function buildVapidHeader(endpoint: string, vapid: VapidConfig, nowSeconds = Math.floor(Date.now() / 1000)) {
  const aud = new URL(endpoint).origin;
  const header = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = b64u(Buffer.from(JSON.stringify({ aud, exp: nowSeconds + 12 * 3600, sub: vapid.subject })));
  const unsigned = `${header}.${payload}`;
  const key = privateKeyFromRaw(fromB64u(vapid.privateKey), fromB64u(vapid.publicKey));
  const signature = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${b64u(signature)}, k=${vapid.publicKey}`;
}

export function encryptWebPushPayload(
  plaintext: Buffer,
  uaPublicRaw: Buffer,
  authSecret: Buffer,
  options?: { salt?: Buffer; asPrivateRaw?: Buffer; asPublicRaw?: Buffer; recordSize?: number },
): Buffer {
  if (authSecret.length !== 16) throw new Error('INVALID_AUTH_SECRET');
  const salt = options?.salt ?? randomBytes(16);
  let asPublicRaw: Buffer;
  let asPrivateKey: KeyObject;
  if (options?.asPrivateRaw && options?.asPublicRaw) {
    asPublicRaw = options.asPublicRaw;
    asPrivateKey = privateKeyFromRaw(options.asPrivateRaw, options.asPublicRaw);
  } else {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    asPublicRaw = ecdh.getPublicKey();
    asPrivateKey = privateKeyFromRaw(ecdh.getPrivateKey(), asPublicRaw);
  }

  const uaPublicKey = publicKeyFromRaw(uaPublicRaw);
  const ecdhSecret = diffieHellman({ privateKey: asPrivateKey, publicKey: uaPublicKey });

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublicRaw, asPublicRaw]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));

  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const padded = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(options?.recordSize ?? 4096, 16);
  header.writeUInt8(asPublicRaw.length, 20);
  return Buffer.concat([header, asPublicRaw, encrypted]);
}

export async function sendWebPush(
  subscription: PushSubscriptionInput,
  payload: object,
  vapid: VapidConfig,
  fetcher: typeof fetch = fetch,
): Promise<PushResult> {
  if (!isAllowedPushEndpoint(subscription.endpoint)) {
    return { ok: false, gone: true, status: 400, detail: 'INVALID_ENDPOINT' };
  }
  const body = encryptWebPushPayload(
    Buffer.from(JSON.stringify(payload), 'utf8'),
    fromB64u(subscription.p256dh),
    fromB64u(subscription.auth),
  );
  const authorization = buildVapidHeader(subscription.endpoint, vapid);
  const response = await fetcher(subscription.endpoint, {
    method: 'POST',
    headers: {
      Authorization: authorization,
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      TTL: '86400',
      Urgency: 'high',
    },
    body: new Uint8Array(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status >= 200 && response.status < 300) {
    return { ok: true, status: response.status };
  }
  return {
    ok: false,
    gone: response.status === 404 || response.status === 410,
    status: response.status,
    detail: `HTTP_${response.status}`,
  };
}
