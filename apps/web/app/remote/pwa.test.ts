import { describe, expect, it } from 'vitest';
import { extractPairCode } from './pwa';

const SAMPLE = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde';

describe('extractPairCode', () => {
  it('extracts a 43-char code from full pairing URLs, fragments, and raw codes', () => {
    expect(extractPairCode(`https://ai.mddxz.top/remote#pair=${SAMPLE}`)).toBe(SAMPLE);
    expect(extractPairCode(`https://ai.mddxz.top/remote?pair=${SAMPLE}`)).toBe(SAMPLE);
    expect(extractPairCode(`#pair=${SAMPLE}`)).toBe(SAMPLE);
    expect(extractPairCode(SAMPLE)).toBe(SAMPLE);
  });

  it('rejects empty or invalid codes', () => {
    expect(extractPairCode('')).toBeNull();
    expect(extractPairCode('https://ai.mddxz.top/remote#pair=short')).toBeNull();
    expect(extractPairCode('not-a-valid-code')).toBeNull();
  });
});
