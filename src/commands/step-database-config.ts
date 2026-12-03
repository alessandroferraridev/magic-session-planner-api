/**
 * Database settings for Workflow steps. Steps are bundled separately from
 * the Nest app (no DI), and must not pull class-validator into that bundle,
 * so this reads the same variables with plain checks. Errors name variables,
 * never values.
 */
export interface StepDatabaseConfig {
  url: string;
  ssl: boolean;
  poolMax: number;
  connectTimeoutMs: number;
}

export function stepDatabaseConfig(env: NodeJS.ProcessEnv): StepDatabaseConfig {
  const url = env.DATABASE_URL ?? '';
  let valid = false;
  try {
    const parsed = new URL(url);
    valid =
      (parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:') &&
      parsed.hostname.length > 0;
  } catch {
    valid = false;
  }
  if (!valid) throw new Error('DATABASE_URL is invalid');

  const ssl = (env.DATABASE_SSL ?? 'false').trim().toLowerCase();
  if (ssl !== 'true' && ssl !== 'false')
    throw new Error('DATABASE_SSL is invalid');
  if (
    (env.APP_ENV === 'staging' || env.APP_ENV === 'production') &&
    ssl !== 'true'
  ) {
    throw new Error('DATABASE_SSL must be true in staging and production');
  }

  const timeout = Number(env.DATABASE_CONNECT_TIMEOUT_MS ?? 3000);
  return {
    url,
    ssl: ssl === 'true',
    poolMax: 1,
    connectTimeoutMs:
      Number.isInteger(timeout) && timeout >= 100 ? timeout : 3000,
  };
}
