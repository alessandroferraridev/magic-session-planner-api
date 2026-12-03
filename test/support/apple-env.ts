import { generateKeyPairSync, randomBytes } from 'node:crypto';

export const TEST_APPLE_BUNDLE_ID = 'com.example.msp.test';
export const TEST_APPLE_SERVICE_ID = 'com.example.msp.test.web';
export const TEST_APPLE_RETURN_URL = 'magicsessionplanner-test://auth/apple';

const { privateKey } = generateKeyPairSync('ec', {
  namedCurve: 'P-256',
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

/**
 * Test-only Sign in with Apple configuration (synthetic identifiers and a
 * throwaway key). Real Apple endpoints are never called: tests inject a
 * controlled AppleClient and controlled issuer keys through DI.
 */
export const APPLE_TEST_ENV: NodeJS.ProcessEnv = {
  APPLE_BUNDLE_ID: TEST_APPLE_BUNDLE_ID,
  APPLE_SERVICE_ID: TEST_APPLE_SERVICE_ID,
  APPLE_TEAM_ID: 'TESTTEAM01',
  APPLE_KEY_ID: 'TESTKEY001',
  APPLE_PRIVATE_KEY: privateKey,
  APPLE_REDIRECT_URI: 'https://api.example.test/v1/auth/apple/callback',
  APPLE_APP_RETURN_URL: TEST_APPLE_RETURN_URL,
  AUTH_CREDENTIAL_KEY: randomBytes(32).toString('base64'),
};
