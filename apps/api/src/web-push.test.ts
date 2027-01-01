import { createPublicKey, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildVapidHeader, encryptWebPushPayload, generateVapidKeys, isAllowedPushEndpoint } from './web-push.js';

describe('web-push RFC 8291 & RFC 8292', () => {
  it('matches the official RFC 8291 Section 5 aes128gcm test vector bit-for-bit', () => {
    const plaintext = Buffer.from('When I grow up, I want to be a watermelon', 'utf8');
    const uaPublic = Buffer.from('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', 'base64url');
    const authSecret = Buffer.from('BTBZMqHH6r4Tts7J_aSIgg', 'base64url');
    const asPrivate = Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url');
    const asPublic = Buffer.from('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8', 'base64url');
    const salt = Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url');

    const body = encryptWebPushPayload(plaintext, uaPublic, authSecret, {
      salt,
      asPrivateRaw: asPrivate,
      asPublicRaw: asPublic,
      recordSize: 4096,
    });

    expect(body.subarray(0, 86).toString('base64url')).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
    );
    expect(body.subarray(86).toString('base64url')).toBe(
      '8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ',
    );
  });

  it('generates valid VAPID keys and signs verifiable ES256 JWT headers', () => {
    const keys = generateVapidKeys();
    const header = buildVapidHeader('https://web.push.apple.com/QB123', {
      ...keys,
      subject: 'mailto:support@mddxz.top',
    }, 1_800_000_000);
    const match = /^vapid t=([^,]+), k=(.+)$/.exec(header);
    expect(match).not.toBeNull();
    const [, jwt, pub] = match!;
    expect(pub).toBe(keys.publicKey);
    const [h, p, s] = jwt.split('.');
    expect(JSON.parse(Buffer.from(p, 'base64url').toString('utf8'))).toEqual({
      aud: 'https://web.push.apple.com',
      exp: 1_800_000_000 + 12 * 3600,
      sub: 'mailto:support@mddxz.top',
    });
    const raw = Buffer.from(pub, 'base64url');
    const pubKey = createPublicKey({
      key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33, 65).toString('base64url') },
      format: 'jwk',
    });
    expect(verify('sha256', Buffer.from(`${h}.${p}`), { key: pubKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'))).toBe(true);
  });

  it('validates allowed push endpoints and blocks local/IP targets', () => {
    expect(isAllowedPushEndpoint('https://web.push.apple.com/QBabc')).toBe(true);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(isAllowedPushEndpoint('http://web.push.apple.com/abc')).toBe(false);
    expect(isAllowedPushEndpoint('https://127.0.0.1/abc')).toBe(false);
    expect(isAllowedPushEndpoint('https://localhost/abc')).toBe(false);
  });
});
