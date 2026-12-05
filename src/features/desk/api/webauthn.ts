// Browser side of the Desk passkey ceremonies.
//
// The server sends WebAuthn options with every binary field base64url-encoded.
// These helpers decode them for `navigator.credentials`, then encode the
// browser's answer back to base64url for the server to verify.

import type {
  PasskeyCreationOptionsJSON,
  PasskeyRequestOptionsJSON,
  WebAuthnAssertion,
  WebAuthnRegistrationCredential,
} from './deskTypes';

export function base64UrlEncode(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (const byte of view) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export class PasskeyError extends Error {
  readonly reason: 'unsupported' | 'cancelled' | 'failed';

  constructor(reason: PasskeyError['reason'], message: string) {
    super(message);
    this.name = 'PasskeyError';
    this.reason = reason;
  }
}

export function isPasskeySupported(): boolean {
  return typeof window !== 'undefined'
    && typeof window.PublicKeyCredential !== 'undefined'
    && typeof navigator.credentials?.create === 'function'
    && typeof navigator.credentials?.get === 'function';
}

function requireSupport(): void {
  if (!isPasskeySupported()) {
    throw new PasskeyError('unsupported', 'This browser does not support passkeys.');
  }
}

// The user closing the browser prompt surfaces as `NotAllowedError`.
function toPasskeyError(error: unknown): PasskeyError {
  if (error instanceof PasskeyError) return error;
  if (error instanceof DOMException && error.name === 'NotAllowedError') {
    return new PasskeyError('cancelled', 'The passkey prompt was dismissed.');
  }
  const message = error instanceof Error ? error.message : 'The passkey ceremony failed.';
  return new PasskeyError('failed', message);
}

interface CredentialDescriptorJSON {
  id: string;
  type: 'public-key';
  transports?: string[];
}

function toDescriptor(credential: CredentialDescriptorJSON): PublicKeyCredentialDescriptor {
  return {
    id: base64UrlDecode(credential.id),
    type: credential.type,
    transports: credential.transports as AuthenticatorTransport[] | undefined,
  };
}

export function toCreationOptions(options: PasskeyCreationOptionsJSON): PublicKeyCredentialCreationOptions {
  return {
    challenge: base64UrlDecode(options.challenge),
    rp: options.rp,
    user: {
      id: base64UrlDecode(options.user.id),
      name: options.user.name,
      displayName: options.user.displayName,
    },
    pubKeyCredParams: options.pubKeyCredParams,
    timeout: options.timeout,
    excludeCredentials: options.excludeCredentials?.map(toDescriptor),
    authenticatorSelection: options.authenticatorSelection,
    attestation: options.attestation,
  };
}

export function toRequestOptions(options: PasskeyRequestOptionsJSON): PublicKeyCredentialRequestOptions {
  return {
    challenge: base64UrlDecode(options.challenge),
    rpId: options.rpId,
    timeout: options.timeout,
    allowCredentials: options.allowCredentials?.map(toDescriptor),
    userVerification: options.userVerification,
  };
}

/** Creates a passkey on this device and returns the attestation for the server. */
export async function createPasskey(options: PasskeyCreationOptionsJSON): Promise<WebAuthnRegistrationCredential> {
  requireSupport();
  let credential: Credential | null;
  try {
    credential = await navigator.credentials.create({ publicKey: toCreationOptions(options) });
  } catch (error) {
    throw toPasskeyError(error);
  }
  if (!(credential instanceof PublicKeyCredential)) {
    throw new PasskeyError('failed', 'The browser returned no passkey.');
  }
  const response = credential.response as AuthenticatorAttestationResponse;
  const transports = typeof response.getTransports === 'function' ? response.getTransports() : [];
  return {
    credential_id: base64UrlEncode(credential.rawId),
    client_data_json: base64UrlEncode(response.clientDataJSON),
    attestation_object: base64UrlEncode(response.attestationObject),
    transports,
  };
}

/** Signs the server's step-up challenge with an existing passkey. */
export async function getPasskeyAssertion(
  challengeId: string,
  options: PasskeyRequestOptionsJSON,
): Promise<WebAuthnAssertion> {
  requireSupport();
  let credential: Credential | null;
  try {
    credential = await navigator.credentials.get({ publicKey: toRequestOptions(options) });
  } catch (error) {
    throw toPasskeyError(error);
  }
  if (!(credential instanceof PublicKeyCredential)) {
    throw new PasskeyError('failed', 'The browser returned no passkey assertion.');
  }
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    challenge_id: challengeId,
    credential_id: base64UrlEncode(credential.rawId),
    client_data_json: base64UrlEncode(response.clientDataJSON),
    authenticator_data: base64UrlEncode(response.authenticatorData),
    signature: base64UrlEncode(response.signature),
    user_handle: response.userHandle ? base64UrlEncode(response.userHandle) : null,
  };
}
