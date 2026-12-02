import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Encryption of provider revocation credentials at rest (authentication.md:
 * "encrypted provider refresh/revocation credential ... key outside
 * PostgreSQL"). AES-256-GCM; layout: version(1) | iv(12) | tag(16) | data.
 */
const VERSION = 1;

export interface ProviderCredential {
  /** Apple client the refresh token was issued to (bundle or services ID). */
  clientId: string;
  refreshToken: string;
}

export function encryptCredential(
  key: Buffer,
  credential: ProviderCredential,
): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([
    cipher.update(JSON.stringify(credential), 'utf8'),
    cipher.final(),
  ]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), data]);
}

export function decryptCredential(
  key: Buffer,
  sealed: Buffer,
): ProviderCredential {
  if (sealed.length < 30 || sealed[0] !== VERSION) {
    throw new Error('Unsupported credential envelope');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(1, 13));
  decipher.setAuthTag(sealed.subarray(13, 29));
  const json = Buffer.concat([
    decipher.update(sealed.subarray(29)),
    decipher.final(),
  ]).toString('utf8');
  const parsed = JSON.parse(json) as Partial<ProviderCredential>;
  if (
    typeof parsed.clientId !== 'string' ||
    typeof parsed.refreshToken !== 'string'
  ) {
    throw new Error('Malformed credential');
  }
  return { clientId: parsed.clientId, refreshToken: parsed.refreshToken };
}
