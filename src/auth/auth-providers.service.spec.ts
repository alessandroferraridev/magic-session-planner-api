import { describe, expect, it } from '@jest/globals';
import { loadConfig } from '../config/app-config.js';
import { ApiException } from '../common/errors/api-error.js';
import { APPLE_TEST_ENV } from '../../test/support/apple-env.js';
import { AuthProvidersService } from './auth-providers.service.js';

const service = (AUTH_PROVIDERS?: string) =>
  new AuthProvidersService(
    loadConfig({
      APP_ENV: 'test',
      DATABASE_URL: 'postgres://u:p@h/db',
      ...(AUTH_PROVIDERS ? { AUTH_PROVIDERS, ...APPLE_TEST_ENV } : {}),
    }),
  );

describe('AuthProvidersService', () => {
  it('lists only enabled providers with their per-platform flows', () => {
    expect(service().list()).toEqual({
      providers: [
        {
          id: 'google',
          flows: { android: 'native', ios: 'native', web: 'web' },
        },
      ],
    });
    expect(service('google,apple').list().providers).toEqual([
      { id: 'google', flows: { android: 'native', ios: 'native', web: 'web' } },
      {
        id: 'apple',
        flows: { android: 'browser', ios: 'native', web: 'unavailable' },
      },
    ]);
  });

  it('refuses disabled or unknown providers with a stable code', () => {
    const svc = service();
    expect(svc.requireEnabled('google').issuer).toBe(
      'https://accounts.google.com',
    );
    for (const provider of ['apple', 'facebook', '']) {
      try {
        svc.requireEnabled(provider);
        throw new Error('expected refusal');
      } catch (error) {
        expect(error).toBeInstanceOf(ApiException);
        expect((error as ApiException).code).toBe('AUTH_PROVIDER_DISABLED');
        expect((error as ApiException).getStatus()).toBe(403);
      }
    }
    expect(service('google,apple').requireEnabled('apple').jwksUri).toBe(
      'https://appleid.apple.com/auth/keys',
    );
  });
});
