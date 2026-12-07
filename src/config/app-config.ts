import { plainToInstance, Transform } from 'class-transformer';
import {
  parseAppleConfig,
  parseCredentialKey,
  type AppleConfig,
} from '../auth/apple-config.js';
import {
  IDENTITY_PROVIDER_IDS,
  isIdentityProviderId,
  type IdentityProviderId,
} from '../auth/identity-providers.js';
import {
  IsBoolean,
  IsOptional,
  MinLength,
  IsIn,
  IsInt,
  IsString,
  Max,
  Min,
  validateSync,
} from 'class-validator';

export const DEPLOYMENT_ENVIRONMENTS = [
  'local',
  'test',
  'staging',
  'production',
] as const;
export type DeploymentEnvironment = (typeof DEPLOYMENT_ENVIRONMENTS)[number];

export const LOG_LEVELS = [
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
  'silent',
] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const toBoolean = ({ value }: { value: unknown }): unknown => {
  if (typeof value !== 'string') return value;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  return value;
};

const toInt = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' && /^\d+$/.test(value.trim())
    ? Number(value.trim())
    : value;

/**
 * Raw process environment contract. Every variable is validated at startup;
 * an invalid or missing value stops the process before it serves traffic.
 */
class EnvironmentVariables {
  /** Explicit deployment environment. Never inferred from NODE_ENV. */
  @IsIn(DEPLOYMENT_ENVIRONMENTS)
  APP_ENV: DeploymentEnvironment;

  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT = 3000;

  @IsString()
  DATABASE_URL: string;

  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(20)
  DATABASE_POOL_MAX = 5;

  @Transform(toBoolean)
  @IsBoolean()
  DATABASE_SSL = false;

  @Transform(toInt)
  @IsInt()
  @Min(100)
  @Max(30000)
  DATABASE_CONNECT_TIMEOUT_MS = 3000;

  @IsIn(LOG_LEVELS)
  LOG_LEVEL: LogLevel = 'info';

  /** Durable-command prototype route; never allowed in production. */
  @Transform(toBoolean)
  @IsBoolean()
  COMMAND_PROBE_ENABLED = false;

  /** HMAC key for idempotency request digests (kept outside PostgreSQL). */
  @IsOptional()
  @IsString()
  @MinLength(32)
  COMMAND_DIGEST_KEY?: string;

  /**
   * Comma-separated sign-in providers enabled in this deployment. Apple is
   * implemented-ready but off until the Apple Developer Program is funded.
   */
  @IsString()
  AUTH_PROVIDERS = 'google';

  /** JSON array of {"kid","privateKeyPem"} RS256 keys; the first one signs. */
  @IsOptional()
  @IsString()
  AUTH_JWT_PRIVATE_KEYS?: string;

  @IsString()
  AUTH_JWT_ISSUER = 'magic-session-planner-api';

  @IsString()
  AUTH_JWT_AUDIENCE = 'magic-session-planner-app';

  /** HMAC key for installation/IP throttle buckets (kept outside PostgreSQL). */
  @IsOptional()
  @IsString()
  @MinLength(32)
  AUTH_HASH_KEY?: string;

  /** Google OAuth Web (server) client ID: the expected ID token audience. */
  @IsOptional()
  @IsString()
  GOOGLE_WEB_CLIENT_ID?: string;

  /**
   * Geoapify Free API key (server-side only) for host address lookup and
   * canonical city resolution. Without it lookups answer 503
   * GEOCODING_UNAVAILABLE; there is no paid fallback.
   */
  @IsOptional()
  @IsString()
  GEOAPIFY_API_KEY?: string;

  /**
   * Comma-separated exact origins of the web app allowed by CORS (web.md),
   * e.g. https://msp-web-staging.vercel.app. No wildcards; https outside
   * local/test. Unset: no cross-origin access (local adds the Expo dev
   * server origin).
   */
  @IsOptional()
  @IsString()
  WEB_ALLOWED_ORIGINS?: string;
}

export interface AppConfig {
  readonly appEnv: DeploymentEnvironment;
  readonly port: number;
  readonly database: {
    readonly url: string;
    readonly poolMax: number;
    readonly ssl: boolean;
    readonly connectTimeoutMs: number;
  };
  readonly logLevel: LogLevel;
  /** Swagger UI and OpenAPI JSON routes are never registered in production. */
  readonly apiDocsEnabled: boolean;
  /** Enabled sign-in providers, in display order. Never empty. */
  readonly authProviders: readonly IdentityProviderId[];
  readonly auth: {
    /** Null outside staging/production: an ephemeral key is generated. */
    readonly jwtPrivateKeys: readonly JwtKeyConfig[] | null;
    readonly jwtIssuer: string;
    readonly jwtAudience: string;
    /** Null outside staging/production: an ephemeral key is generated. */
    readonly hashKey: string | null;
    readonly googleWebClientId: string | null;
    /** Present only when Apple is enabled (all APPLE_* variables validated). */
    readonly apple: AppleConfig | null;
    /** AES-256-GCM key for provider revocation credentials; required with Apple. */
    readonly credentialKey: Buffer | null;
  };
  readonly places: {
    /** Null: geocoding is explicitly unavailable (no paid fallback). */
    readonly geoapifyApiKey: string | null;
  };
  readonly web: {
    /** Exact origins allowed by CORS; empty disables cross-origin access. */
    readonly allowedOrigins: readonly string[];
  };
  readonly commands: {
    /** Exposes /v1/diagnostics/command-probe and the Workflow routes. */
    readonly probeEnabled: boolean;
    readonly digestKey: string | null;
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');

export interface JwtKeyConfig {
  readonly kid: string;
  readonly privateKeyPem: string;
}

/** Parses AUTH_JWT_PRIVATE_KEYS; null when unset, 'invalid' when malformed. */
export function parseJwtKeys(
  value: string | undefined,
): JwtKeyConfig[] | null | 'invalid' {
  if (!value?.trim()) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return 'invalid';
    const keys = parsed.map(
      (k: { kid?: unknown; privateKeyPem?: unknown }) => ({
        kid: k?.kid,
        privateKeyPem: k?.privateKeyPem,
      }),
    );
    const valid = keys.every(
      (k) =>
        typeof k.kid === 'string' &&
        /^[A-Za-z0-9._-]{1,64}$/.test(k.kid) &&
        typeof k.privateKeyPem === 'string' &&
        k.privateKeyPem.includes('PRIVATE KEY'),
    );
    if (!valid || new Set(keys.map((k) => k.kid)).size !== keys.length)
      return 'invalid';
    return keys.map((k) => Object.freeze(k as JwtKeyConfig));
  } catch {
    return 'invalid';
  }
}

/** Parses AUTH_PROVIDERS; null when empty, unknown or duplicated. */
export function parseAuthProviders(
  value: string | undefined,
): IdentityProviderId[] | null {
  const ids = (value ?? '')
    .split(',')
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
  if (ids.length === 0 || new Set(ids).size !== ids.length) return null;
  return ids.every((id) => isIdentityProviderId(id)) ? ids : null;
}

/** Expo's web dev server, allowed by default in local development only. */
export const LOCAL_WEB_ORIGIN = 'http://localhost:8081';

/**
 * Parses WEB_ALLOWED_ORIGINS into exact, normalized origins. Returns
 * 'invalid' for wildcards, paths, credentials or (when `httpsOnly`) http.
 */
export function parseWebOrigins(
  value: string | undefined,
  httpsOnly: boolean,
): string[] | 'invalid' {
  const items = (value ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  const origins: string[] = [];
  for (const item of items) {
    let url: URL;
    try {
      url = new URL(item);
    } catch {
      return 'invalid';
    }
    const allowed = httpsOnly ? ['https:'] : ['https:', 'http:'];
    if (
      !allowed.includes(url.protocol) ||
      item.includes('*') ||
      url.username ||
      url.password ||
      url.origin !== item.replace(/\/$/, '')
    )
      return 'invalid';
    if (!origins.includes(url.origin)) origins.push(url.origin);
  }
  return origins;
}

export class ConfigValidationError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid environment configuration:\n- ${problems.join('\n- ')}`);
    this.name = 'ConfigValidationError';
  }
}

const isPostgresUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'postgres:' || url.protocol === 'postgresql:') &&
      url.hostname.length > 0 &&
      url.pathname.length > 1
    );
  } catch {
    return false;
  }
};

/**
 * Validates and normalizes raw environment variables.
 * Error messages name the variable but never echo its value, so secrets such
 * as DATABASE_URL cannot leak into startup logs.
 */
export function loadConfig(raw: NodeJS.ProcessEnv): AppConfig {
  const env = plainToInstance(EnvironmentVariables, { ...raw });
  const problems = validateSync(env, { whitelist: false }).map(
    (error) => `${error.property} is invalid`,
  );

  if (
    typeof env.DATABASE_URL === 'string' &&
    !isPostgresUrl(env.DATABASE_URL)
  ) {
    problems.push(
      'DATABASE_URL must be a postgres:// URL with a database name',
    );
  }

  const remote = env.APP_ENV === 'staging' || env.APP_ENV === 'production';
  const authProviders = parseAuthProviders(env.AUTH_PROVIDERS);
  const jwtKeys = parseJwtKeys(env.AUTH_JWT_PRIVATE_KEYS);
  if (jwtKeys === 'invalid') {
    problems.push(
      'AUTH_JWT_PRIVATE_KEYS must be a JSON array of {kid, privateKeyPem}',
    );
  }
  if (remote) {
    if (jwtKeys === null)
      problems.push(
        'AUTH_JWT_PRIVATE_KEYS is required in staging and production',
      );
    if (!env.AUTH_HASH_KEY)
      problems.push('AUTH_HASH_KEY is required in staging and production');
    if (authProviders?.includes('google') && !env.GOOGLE_WEB_CLIENT_ID) {
      problems.push(
        'GOOGLE_WEB_CLIENT_ID is required when Google sign-in is enabled',
      );
    }
  }
  const credentialKey = parseCredentialKey(raw.AUTH_CREDENTIAL_KEY);
  if (credentialKey === 'invalid')
    problems.push('AUTH_CREDENTIAL_KEY must be base64 of 32 bytes');
  let apple: AppleConfig | null = null;
  if (authProviders?.includes('apple')) {
    const parsed = parseAppleConfig(raw);
    problems.push(...parsed.problems);
    apple = parsed.config;
    if (credentialKey === null)
      problems.push(
        'AUTH_CREDENTIAL_KEY is required when Apple sign-in is enabled',
      );
  }
  if (!authProviders) {
    problems.push(
      `AUTH_PROVIDERS must be a non-empty comma-separated subset of: ${IDENTITY_PROVIDER_IDS.join(', ')}`,
    );
  }

  if (env.COMMAND_PROBE_ENABLED === true) {
    if (env.APP_ENV === 'production') {
      problems.push('COMMAND_PROBE_ENABLED must be false in production');
    }
    if (!env.COMMAND_DIGEST_KEY) {
      problems.push(
        'COMMAND_DIGEST_KEY is required when COMMAND_PROBE_ENABLED is true',
      );
    }
  }

  const webOrigins = parseWebOrigins(env.WEB_ALLOWED_ORIGINS, remote);
  if (webOrigins === 'invalid') {
    problems.push(
      `WEB_ALLOWED_ORIGINS must list exact ${remote ? 'https' : 'http(s)'} origins without paths or wildcards`,
    );
  }

  if (remote && env.DATABASE_SSL !== true) {
    problems.push('DATABASE_SSL must be true in staging and production');
  }

  if (problems.length > 0) {
    throw new ConfigValidationError(problems);
  }

  return Object.freeze({
    appEnv: env.APP_ENV,
    port: env.PORT,
    database: Object.freeze({
      url: env.DATABASE_URL,
      poolMax: env.DATABASE_POOL_MAX,
      ssl: env.DATABASE_SSL,
      connectTimeoutMs: env.DATABASE_CONNECT_TIMEOUT_MS,
    }),
    logLevel: env.LOG_LEVEL,
    apiDocsEnabled: env.APP_ENV !== 'production',
    authProviders: Object.freeze([...(authProviders ?? [])]),
    auth: Object.freeze({
      jwtPrivateKeys: jwtKeys === 'invalid' ? null : jwtKeys,
      jwtIssuer: env.AUTH_JWT_ISSUER,
      jwtAudience: env.AUTH_JWT_AUDIENCE,
      hashKey: env.AUTH_HASH_KEY ?? null,
      googleWebClientId: env.GOOGLE_WEB_CLIENT_ID?.trim() || null,
      apple,
      credentialKey: credentialKey === 'invalid' ? null : credentialKey,
    }),
    places: Object.freeze({
      geoapifyApiKey: env.GEOAPIFY_API_KEY?.trim() || null,
    }),
    web: Object.freeze({
      allowedOrigins: Object.freeze(
        webOrigins === 'invalid'
          ? []
          : env.APP_ENV === 'local' && webOrigins.length === 0
            ? [LOCAL_WEB_ORIGIN]
            : webOrigins,
      ),
    }),
    commands: Object.freeze({
      probeEnabled: env.COMMAND_PROBE_ENABLED,
      digestKey: env.COMMAND_DIGEST_KEY ?? null,
    }),
  });
}
