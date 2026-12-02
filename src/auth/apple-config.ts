/**
 * Sign in with Apple settings (authentication.md "Provider availability").
 * Plain parsing without class-validator so the maintenance script can reuse
 * it. Required only when Apple is enabled; values are never echoed.
 */
export interface AppleConfig {
  /** iOS App ID: audience of native iOS ID tokens and client of their codes. */
  readonly bundleId: string;
  /** Services ID: audience of the Android browser flow. */
  readonly serviceId: string;
  readonly teamId: string;
  readonly keyId: string;
  /** PKCS#8 PEM of the Sign in with Apple key (client secret signing). */
  readonly privateKeyPem: string;
  /** Registered HTTPS callback: https://<api host>/v1/auth/apple/callback. */
  readonly redirectUri: string;
  /** Fixed allowlisted app return route receiving only the completion code. */
  readonly appReturnUrl: string;
}

export const APPLE_ENV_KEYS = [
  'APPLE_BUNDLE_ID',
  'APPLE_SERVICE_ID',
  'APPLE_TEAM_ID',
  'APPLE_KEY_ID',
  'APPLE_PRIVATE_KEY',
  'APPLE_REDIRECT_URI',
  'APPLE_APP_RETURN_URL',
] as const;

const isHttpsUrl = (value: string) => {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
};

const isAppUrl = (value: string) => {
  try {
    const url = new URL(value);
    return /^magicsessionplanner(-[a-z]+)?:$/.test(url.protocol);
  } catch {
    return false;
  }
};

export function parseAppleConfig(env: NodeJS.ProcessEnv): {
  config: AppleConfig | null;
  problems: string[];
} {
  const value = (key: (typeof APPLE_ENV_KEYS)[number]) =>
    env[key]?.trim() ?? '';
  const missing = APPLE_ENV_KEYS.filter((key) => !value(key));
  if (missing.length > 0) {
    return {
      config: null,
      problems: missing.map(
        (key) => `${key} is required when Apple sign-in is enabled`,
      ),
    };
  }
  const problems: string[] = [];
  const privateKeyPem = value('APPLE_PRIVATE_KEY').replace(/\\n/g, '\n');
  if (!privateKeyPem.includes('PRIVATE KEY'))
    problems.push('APPLE_PRIVATE_KEY must be a PKCS#8 PEM');
  if (!isHttpsUrl(value('APPLE_REDIRECT_URI')))
    problems.push('APPLE_REDIRECT_URI must be an https:// URL');
  if (!isAppUrl(value('APPLE_APP_RETURN_URL')))
    problems.push('APPLE_APP_RETURN_URL must use the app scheme');
  if (problems.length > 0) return { config: null, problems };
  return {
    config: Object.freeze({
      bundleId: value('APPLE_BUNDLE_ID'),
      serviceId: value('APPLE_SERVICE_ID'),
      teamId: value('APPLE_TEAM_ID'),
      keyId: value('APPLE_KEY_ID'),
      privateKeyPem,
      redirectUri: value('APPLE_REDIRECT_URI'),
      appReturnUrl: value('APPLE_APP_RETURN_URL'),
    }),
    problems: [],
  };
}

/** AUTH_CREDENTIAL_KEY: base64 of 32 random bytes (AES-256-GCM). */
export function parseCredentialKey(
  value: string | undefined,
): Buffer | null | 'invalid' {
  if (!value?.trim()) return null;
  const key = Buffer.from(value.trim(), 'base64');
  return key.length === 32 ? key : 'invalid';
}
