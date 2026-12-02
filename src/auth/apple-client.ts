import { importPKCS8, SignJWT } from 'jose';
import type { AppleConfig } from './apple-config.js';

/**
 * Apple's token endpoints (authorization-code exchange and grant
 * revocation). Production uses HTTPS; tests inject a controlled client
 * through the APPLE_CLIENT token. Never logs codes or tokens.
 */
export const APPLE_CLIENT = Symbol('APPLE_CLIENT');

export interface AppleTokenResponse {
  idToken: string;
  refreshToken: string | null;
}

export interface AppleClient {
  exchangeCode(input: {
    code: string;
    clientId: string;
    redirectUri?: string;
  }): Promise<AppleTokenResponse>;
  revoke(input: { refreshToken: string; clientId: string }): Promise<void>;
}

export class AppleRequestError extends Error {
  constructor(readonly reason: string) {
    super(`Apple request failed: ${reason}`);
    this.name = 'AppleRequestError';
  }
}

const APPLE_AUDIENCE = 'https://appleid.apple.com';
const TOKEN_URL = 'https://appleid.apple.com/auth/token';
const REVOKE_URL = 'https://appleid.apple.com/auth/revoke';
const TIMEOUT_MS = 8000;

/** Short-lived ES256 client secret signed with the Sign in with Apple key. */
export async function appleClientSecret(
  config: AppleConfig,
  clientId: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<string> {
  const key = await importPKCS8(config.privateKeyPem, 'ES256');
  return new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: config.keyId })
    .setIssuer(config.teamId)
    .setSubject(clientId)
    .setAudience(APPLE_AUDIENCE)
    .setIssuedAt(nowSeconds)
    .setExpirationTime(nowSeconds + 300)
    .sign(key);
}

export class HttpAppleClient implements AppleClient {
  constructor(
    private readonly config: AppleConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async post(url: string, form: Record<string, string>) {
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new AppleRequestError(`http-${response.status}`);
    return response;
  }

  async exchangeCode(input: {
    code: string;
    clientId: string;
    redirectUri?: string;
  }): Promise<AppleTokenResponse> {
    const form: Record<string, string> = {
      client_id: input.clientId,
      client_secret: await appleClientSecret(this.config, input.clientId),
      code: input.code,
      grant_type: 'authorization_code',
    };
    if (input.redirectUri) form.redirect_uri = input.redirectUri;
    const body = (await (await this.post(TOKEN_URL, form)).json()) as {
      id_token?: unknown;
      refresh_token?: unknown;
    };
    if (typeof body.id_token !== 'string')
      throw new AppleRequestError('missing-id-token');
    return {
      idToken: body.id_token,
      refreshToken:
        typeof body.refresh_token === 'string' ? body.refresh_token : null,
    };
  }

  async revoke(input: { refreshToken: string; clientId: string }) {
    await this.post(REVOKE_URL, {
      client_id: input.clientId,
      client_secret: await appleClientSecret(this.config, input.clientId),
      token: input.refreshToken,
      token_type_hint: 'refresh_token',
    });
  }
}

/** Used while Apple is disabled: every call fails without network access. */
export class DisabledAppleClient implements AppleClient {
  exchangeCode(): Promise<AppleTokenResponse> {
    return Promise.reject(new AppleRequestError('apple-not-configured'));
  }
  revoke(): Promise<void> {
    return Promise.reject(new AppleRequestError('apple-not-configured'));
  }
}

export function createAppleClient(config: AppleConfig | null): AppleClient {
  return config ? new HttpAppleClient(config) : new DisabledAppleClient();
}
