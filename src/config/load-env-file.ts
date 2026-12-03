import { existsSync } from 'node:fs';

/**
 * Loads a local `.env` file when present. Deployed environments inject
 * variables directly; values already set in the environment take precedence.
 */
export function loadLocalEnvFile(path = '.env'): void {
  if (existsSync(path)) process.loadEnvFile(path);
}
