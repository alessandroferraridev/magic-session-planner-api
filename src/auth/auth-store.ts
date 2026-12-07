import { randomUUID } from 'node:crypto';
import { removeSessionDevices } from '../push/push-store.js';
import type { Sql } from '../commands/command-store.js';
import type { IdentityProviderId } from './identity-providers.js';

export type Platform = 'android' | 'ios' | 'web';
export type UserStatus = 'active' | 'suspended' | 'deleting';

export interface AuthTransactionRow {
  id: string;
  provider: string;
  action: string;
  actor_user_id: string | null;
  installation_hash: string;
  platform: Platform;
  nonce_hash: string;
  challenge_hash: string;
  expires_at: Date;
  consumed_at: Date | null;
  verified_provider: IdentityProviderId | null;
  verified_issuer: string | null;
  verified_subject: string | null;
  verified_at: Date | null;
  provider_credential: Buffer | null;
  completion_code_hash: string | null;
  completion_expires_at: Date | null;
}

export type TransactionAction = 'sign-in' | 'link' | 'unlink' | 'delete';

export interface UserRow {
  id: string;
  status: UserStatus;
  display_name: string | null;
  preferred_locale: 'en' | 'it';
  adult_declared_at: Date | null;
  policy_version: string | null;
  policy_accepted_at: Date | null;
  onboarded_at: Date | null;
}

export interface SessionRow {
  id: string;
  user_id: string;
  platform: Platform;
  created_at: Date;
  last_used_at: Date;
  absolute_expires_at: Date;
  revoked_at: Date | null;
}

export async function insertTransaction(
  tx: Sql,
  input: {
    provider: IdentityProviderId;
    action: TransactionAction;
    actorUserId: string | null;
    installationHash: string;
    platform: Platform;
    nonceHash: string;
    challengeHash: string;
    now: Date;
    expiresAt: Date;
  },
): Promise<string> {
  const id = randomUUID();
  await tx.query(
    `INSERT INTO auth_transactions
       (id, provider, action, actor_user_id, installation_hash, platform, nonce_hash, challenge_hash, created_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      id,
      input.provider,
      input.action,
      input.actorUserId,
      input.installationHash,
      input.platform,
      input.nonceHash,
      input.challengeHash,
      input.now,
      input.expiresAt,
    ],
  );
  return id;
}

/** Locks and consumes a transaction; returns it as it was before consumption. */
export async function consumeTransaction(
  tx: Sql,
  id: string,
  now: Date,
): Promise<AuthTransactionRow | null> {
  const { rows } = await tx.query<AuthTransactionRow>(
    'SELECT * FROM auth_transactions WHERE id = $1 FOR UPDATE',
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  if (!row.consumed_at) {
    await tx.query(
      'UPDATE auth_transactions SET consumed_at = $2 WHERE id = $1',
      [id, now],
    );
  }
  return row;
}

export async function findIdentity(
  tx: Sql,
  issuer: string,
  subject: string,
): Promise<{ id: string; user_id: string } | null> {
  const { rows } = await tx.query<{ id: string; user_id: string }>(
    'SELECT id, user_id FROM auth_identities WHERE issuer = $1 AND subject = $2 FOR UPDATE',
    [issuer, subject],
  );
  return rows[0] ?? null;
}

/** First verified sign-in: account (onboarding incomplete) plus its identity. */
export async function createUserWithIdentity(
  tx: Sql,
  input: {
    provider: IdentityProviderId;
    issuer: string;
    subject: string;
    now: Date;
  },
): Promise<{ userId: string; identityId: string }> {
  const userId = randomUUID();
  const identityId = randomUUID();
  await tx.query(
    `INSERT INTO users (id, created_at, updated_at, last_authenticated_at)
     VALUES ($1, $2, $2, $2)`,
    [userId, input.now],
  );
  await tx.query(
    `INSERT INTO auth_identities (id, user_id, provider, issuer, subject, created_at, last_used_at)
     VALUES ($1, $2, $3, $4, $5, $6, $6)`,
    [
      identityId,
      userId,
      input.provider,
      input.issuer,
      input.subject,
      input.now,
    ],
  );
  return { userId, identityId };
}

/**
 * Resolves a verified identity, creating the account on first sign-in. Two
 * concurrent first sign-ins of the same identity converge on one account: the
 * loser of the unique key rolls back to a savepoint and reads the winner.
 */
export async function findOrCreateIdentity(
  tx: Sql,
  identity: { provider: IdentityProviderId; issuer: string; subject: string },
  now: Date,
): Promise<{ id: string; user_id: string }> {
  const existing = await findIdentity(tx, identity.issuer, identity.subject);
  if (existing) return existing;
  await tx.query('SAVEPOINT create_identity');
  try {
    const created = await createUserWithIdentity(tx, { ...identity, now });
    await tx.query('RELEASE SAVEPOINT create_identity');
    return { id: created.identityId, user_id: created.userId };
  } catch (error) {
    if ((error as { code?: string }).code !== '23505') throw error;
    await tx.query('ROLLBACK TO SAVEPOINT create_identity');
    const winner = await findIdentity(tx, identity.issuer, identity.subject);
    if (!winner) throw error;
    return winner;
  }
}

export async function lockUser(
  tx: Sql,
  userId: string,
): Promise<UserRow | null> {
  const { rows } = await tx.query<UserRow>(
    'SELECT * FROM users WHERE id = $1 FOR UPDATE',
    [userId],
  );
  return rows[0] ?? null;
}

export async function findUser(
  tx: Sql,
  userId: string,
): Promise<UserRow | null> {
  const { rows } = await tx.query<UserRow>(
    'SELECT * FROM users WHERE id = $1',
    [userId],
  );
  return rows[0] ?? null;
}

export async function touchSignIn(
  tx: Sql,
  userId: string,
  identityId: string,
  now: Date,
): Promise<void> {
  await tx.query('UPDATE users SET last_authenticated_at = $2 WHERE id = $1', [
    userId,
    now,
  ]);
  await tx.query('UPDATE auth_identities SET last_used_at = $2 WHERE id = $1', [
    identityId,
    now,
  ]);
}

export async function createSession(
  tx: Sql,
  input: {
    userId: string;
    identityId: string;
    installationHash: string;
    platform: Platform;
    now: Date;
    absoluteExpiresAt: Date;
  },
): Promise<string> {
  const id = randomUUID();
  await tx.query(
    `INSERT INTO auth_sessions
       (id, user_id, identity_id, installation_hash, platform, created_at, last_used_at, absolute_expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $6, $7)`,
    [
      id,
      input.userId,
      input.identityId,
      input.installationHash,
      input.platform,
      input.now,
      input.absoluteExpiresAt,
    ],
  );
  return id;
}

export async function insertRefreshToken(
  tx: Sql,
  input: { sessionId: string; tokenHash: string; now: Date; expiresAt: Date },
): Promise<void> {
  await tx.query(
    `INSERT INTO refresh_tokens (id, session_id, token_hash, created_at, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      randomUUID(),
      input.sessionId,
      input.tokenHash,
      input.now,
      input.expiresAt,
    ],
  );
}

export interface RefreshLookup {
  token_id: string;
  token_expires_at: Date;
  consumed_at: Date | null;
  session_id: string;
  user_id: string;
  session_revoked_at: Date | null;
  last_used_at: Date;
  absolute_expires_at: Date;
  user_status: UserStatus;
}

/** Locks the session first, then the token (one consistent lock order). */
export async function lockRefreshToken(
  tx: Sql,
  tokenHash: string,
): Promise<RefreshLookup | null> {
  const { rows: found } = await tx.query<{ session_id: string }>(
    'SELECT session_id FROM refresh_tokens WHERE token_hash = $1',
    [tokenHash],
  );
  const sessionId = found[0]?.session_id;
  if (!sessionId) return null;
  await tx.query('SELECT id FROM auth_sessions WHERE id = $1 FOR UPDATE', [
    sessionId,
  ]);
  const { rows } = await tx.query<RefreshLookup>(
    `SELECT t.id AS token_id, t.expires_at AS token_expires_at, t.consumed_at,
            s.id AS session_id, s.user_id, s.revoked_at AS session_revoked_at,
            s.last_used_at, s.absolute_expires_at, u.status AS user_status
       FROM refresh_tokens t
       JOIN auth_sessions s ON s.id = t.session_id
       JOIN users u ON u.id = s.user_id
      WHERE t.token_hash = $1
      FOR UPDATE OF t`,
    [tokenHash],
  );
  return rows[0] ?? null;
}

export async function consumeRefreshToken(
  tx: Sql,
  tokenId: string,
  now: Date,
): Promise<void> {
  await tx.query('UPDATE refresh_tokens SET consumed_at = $2 WHERE id = $1', [
    tokenId,
    now,
  ]);
}

export async function touchSession(
  tx: Sql,
  sessionId: string,
  now: Date,
): Promise<void> {
  await tx.query('UPDATE auth_sessions SET last_used_at = $2 WHERE id = $1', [
    sessionId,
    now,
  ]);
}

export async function revokeSession(
  tx: Sql,
  sessionId: string,
  reason: string,
  now: Date,
): Promise<boolean> {
  const { rows } = await tx.query<{ id: string }>(
    `UPDATE auth_sessions SET revoked_at = $2, revoked_reason = $3
      WHERE id = $1 AND revoked_at IS NULL RETURNING id`,
    [sessionId, now, reason],
  );
  // Logout and revocation end the installation's push association.
  await removeSessionDevices(tx, [sessionId]);
  return rows.length > 0;
}

export async function revokeUserSessions(
  tx: Sql,
  userId: string,
  reason: string,
  now: Date,
): Promise<number> {
  const { rows } = await tx.query<{ id: string }>(
    `UPDATE auth_sessions SET revoked_at = $2, revoked_reason = $3
      WHERE user_id = $1 AND revoked_at IS NULL RETURNING id`,
    [userId, now, reason],
  );
  await removeSessionDevices(
    tx,
    rows.map((r) => r.id),
  );
  return rows.length;
}

/**
 * Current-state check behind every protected request: session not revoked,
 * inside its inactivity and absolute limits, and the account active.
 */
export async function findActiveSession(
  tx: Sql,
  sessionId: string,
  userId: string,
  now: Date,
  inactivityMs: number,
): Promise<{ onboarded: boolean } | null> {
  const { rows } = await tx.query<{ onboarded_at: Date | null }>(
    `SELECT u.onboarded_at
       FROM auth_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = $1 AND s.user_id = $2 AND s.revoked_at IS NULL
        AND s.absolute_expires_at > $3 AND s.last_used_at > $4
        AND u.status = 'active'`,
    [sessionId, userId, now, new Date(now.getTime() - inactivityMs)],
  );
  const row = rows[0];
  return row ? { onboarded: row.onboarded_at !== null } : null;
}

export async function listSessions(
  tx: Sql,
  userId: string,
  now: Date,
): Promise<SessionRow[]> {
  const { rows } = await tx.query<SessionRow>(
    `SELECT id, user_id, platform, created_at, last_used_at, absolute_expires_at, revoked_at
       FROM auth_sessions
      WHERE user_id = $1 AND revoked_at IS NULL AND absolute_expires_at > $2
      ORDER BY last_used_at DESC`,
    [userId, now],
  );
  return rows;
}

export async function listIdentities(
  tx: Sql,
  userId: string,
): Promise<{ provider: IdentityProviderId; created_at: Date }[]> {
  const { rows } = await tx.query<{
    provider: IdentityProviderId;
    created_at: Date;
  }>(
    'SELECT provider, created_at FROM auth_identities WHERE user_id = $1 ORDER BY created_at',
    [userId],
  );
  return rows;
}

/** Locks a transaction without consuming it (Apple browser callback). */
export async function lockTransaction(
  tx: Sql,
  id: string,
): Promise<AuthTransactionRow | null> {
  const { rows } = await tx.query<AuthTransactionRow>(
    'SELECT * FROM auth_transactions WHERE id = $1 FOR UPDATE',
    [id],
  );
  return rows[0] ?? null;
}

/**
 * Records the identity verified by a browser callback and the hash of its
 * one-time completion code. Only the first callback of an unconsumed
 * transaction wins.
 */
export async function recordBrowserVerification(
  tx: Sql,
  input: {
    transactionId: string;
    provider: IdentityProviderId;
    issuer: string;
    subject: string;
    credential: Buffer | null;
    completionCodeHash: string;
    completionExpiresAt: Date;
    now: Date;
  },
): Promise<boolean> {
  const { rows } = await tx.query<{ id: string }>(
    `UPDATE auth_transactions
        SET verified_provider = $2, verified_issuer = $3, verified_subject = $4,
            verified_at = $5, provider_credential = $6,
            completion_code_hash = $7, completion_expires_at = $8
      WHERE id = $1 AND verified_provider IS NULL AND consumed_at IS NULL
      RETURNING id`,
    [
      input.transactionId,
      input.provider,
      input.issuer,
      input.subject,
      input.now,
      input.credential,
      input.completionCodeHash,
      input.completionExpiresAt,
    ],
  );
  return rows.length > 0;
}

export interface IdentityRow {
  id: string;
  provider: IdentityProviderId;
  issuer: string;
  subject: string;
  revocation_credential: Buffer | null;
}

/** The user's identities, locked (call after locking the user row). */
export async function lockUserIdentities(
  tx: Sql,
  userId: string,
): Promise<IdentityRow[]> {
  const { rows } = await tx.query<IdentityRow>(
    `SELECT id, provider, issuer, subject, revocation_credential
       FROM auth_identities WHERE user_id = $1 ORDER BY created_at FOR UPDATE`,
    [userId],
  );
  return rows;
}

/** Inserts a linked identity; null when a uniqueness rule refused it. */
export async function insertIdentity(
  tx: Sql,
  input: {
    userId: string;
    provider: IdentityProviderId;
    issuer: string;
    subject: string;
    credential: Buffer | null;
    now: Date;
  },
): Promise<string | null> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO auth_identities
       (id, user_id, provider, issuer, subject, revocation_credential, created_at, last_used_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
     ON CONFLICT DO NOTHING RETURNING id`,
    [
      randomUUID(),
      input.userId,
      input.provider,
      input.issuer,
      input.subject,
      input.credential,
      input.now,
    ],
  );
  return rows[0]?.id ?? null;
}

export async function deleteIdentity(
  tx: Sql,
  identityId: string,
): Promise<void> {
  await tx.query('DELETE FROM auth_identities WHERE id = $1', [identityId]);
}

/** Replaces (or clears) the encrypted provider revocation credential. */
export async function setIdentityCredential(
  tx: Sql,
  identityId: string,
  credential: Buffer | null,
): Promise<void> {
  await tx.query(
    'UPDATE auth_identities SET revocation_credential = $2 WHERE id = $1',
    [identityId, credential],
  );
}

/** Queues a retryable provider grant revocation. */
export async function insertRevocation(
  tx: Sql,
  input: { provider: 'apple'; credential: Buffer; now: Date },
): Promise<void> {
  await tx.query(
    `INSERT INTO provider_revocations (id, provider, credential, created_at, next_attempt_at)
     VALUES ($1, $2, $3, $4, $4)`,
    [randomUUID(), input.provider, input.credential, input.now],
  );
}
