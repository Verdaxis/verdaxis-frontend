import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PasskeyError,
  base64UrlDecode,
  base64UrlEncode,
  getPasskeyAssertion,
  toCreationOptions,
} from '../webauthn';

const bytes = (...values: number[]) => new Uint8Array(values);

class FakePublicKeyCredential {
  readonly rawId: ArrayBuffer;
  readonly response: unknown;

  constructor(rawId: Uint8Array, response: unknown) {
    this.rawId = rawId.buffer as ArrayBuffer;
    this.response = response;
  }
}

describe('passkey helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('round-trips bytes through base64url without padding or unsafe characters', () => {
    const original = bytes(0xfb, 0xff, 0xbf, 0x00, 0x10);
    const encoded = base64UrlEncode(original);

    expect(encoded).toBe('-_-_ABA');
    expect(Array.from(base64UrlDecode(encoded))).toEqual(Array.from(original));
  });

  it('decodes the binary fields of the creation options', () => {
    const options = toCreationOptions({
      challenge: 'AQID',
      rp: { id: 'verdaxis.exchange', name: 'Verdaxis' },
      user: { id: 'BAU', name: 'trader@example.com', displayName: 'Trader' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      excludeCredentials: [{ id: 'Bg', type: 'public-key' }],
    });

    expect(Array.from(new Uint8Array(options.challenge as ArrayBuffer))).toEqual([1, 2, 3]);
    expect(Array.from(new Uint8Array(options.user.id as ArrayBuffer))).toEqual([4, 5]);
    expect(Array.from(new Uint8Array(options.excludeCredentials?.[0].id as ArrayBuffer))).toEqual([6]);
  });

  it('encodes an assertion for the server and keeps the challenge ID', async () => {
    const credential = new FakePublicKeyCredential(bytes(9, 9), {
      clientDataJSON: bytes(1).buffer,
      authenticatorData: bytes(2).buffer,
      signature: bytes(3).buffer,
      userHandle: null,
    });
    vi.stubGlobal('PublicKeyCredential', FakePublicKeyCredential);
    vi.stubGlobal('navigator', {
      credentials: { create: vi.fn(), get: vi.fn(async () => credential) },
    });

    const assertion = await getPasskeyAssertion('challenge-7', { challenge: 'AQID', userVerification: 'required' });

    expect(assertion).toEqual({
      challenge_id: 'challenge-7',
      credential_id: 'CQk',
      client_data_json: 'AQ',
      authenticator_data: 'Ag',
      signature: 'Aw',
      user_handle: null,
    });
  });

  it('reports a dismissed prompt as cancelled', async () => {
    vi.stubGlobal('PublicKeyCredential', FakePublicKeyCredential);
    vi.stubGlobal('navigator', {
      credentials: {
        create: vi.fn(),
        get: vi.fn(async () => {
          throw new DOMException('dismissed', 'NotAllowedError');
        }),
      },
    });

    await expect(getPasskeyAssertion('c', { challenge: 'AQID' })).rejects.toMatchObject({ reason: 'cancelled' });
  });

  it('reports a browser without passkeys as unsupported', async () => {
    vi.stubGlobal('PublicKeyCredential', undefined);

    const failure = getPasskeyAssertion('c', { challenge: 'AQID' });

    await expect(failure).rejects.toBeInstanceOf(PasskeyError);
    await expect(failure).rejects.toMatchObject({ reason: 'unsupported' });
  });
});
