import {
  APPLE_CLIENT,
  AppleRequestError,
  type AppleClient,
  type AppleTokenResponse,
} from '../../src/auth/apple-client.js';

/**
 * Stand-in for Apple's token/revoke endpoints. Tests register which
 * authorization codes are valid and what they return; revocations are
 * recorded and can be made to fail.
 */
export class ControlledAppleClient implements AppleClient {
  private readonly codes = new Map<
    string,
    { clientId: string; response: AppleTokenResponse }
  >();
  readonly revoked: { refreshToken: string; clientId: string }[] = [];
  failRevocations = false;

  get provider(): { provide: symbol; useValue: AppleClient } {
    return { provide: APPLE_CLIENT, useValue: this };
  }

  /** One-time code accepted for `clientId`. */
  register(code: string, clientId: string, response: AppleTokenResponse): void {
    this.codes.set(code, { clientId, response });
  }

  exchangeCode(input: {
    code: string;
    clientId: string;
  }): Promise<AppleTokenResponse> {
    const found = this.codes.get(input.code);
    this.codes.delete(input.code);
    if (!found || found.clientId !== input.clientId) {
      return Promise.reject(new AppleRequestError('http-400'));
    }
    return Promise.resolve(found.response);
  }

  revoke(input: { refreshToken: string; clientId: string }): Promise<void> {
    if (this.failRevocations) {
      return Promise.reject(new AppleRequestError('http-503'));
    }
    this.revoked.push(input);
    return Promise.resolve();
  }
}
