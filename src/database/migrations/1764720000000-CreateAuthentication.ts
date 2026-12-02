import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Identity, onboarding and application sessions (authentication.md,
 * data-and-api.md "Main entities"). No provider email/name is stored, no raw
 * refresh secret, nonce or challenge: only hashes.
 */
export class CreateAuthentication1764720000000 implements MigrationInterface {
  name = 'CreateAuthentication1764720000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE users (
        id uuid PRIMARY KEY,
        status text NOT NULL DEFAULT 'active'
          CHECK (status IN ('active', 'suspended', 'deleting')),
        display_name text,
        preferred_locale text NOT NULL DEFAULT 'en' CHECK (preferred_locale IN ('en', 'it')),
        adult_declared_at timestamptz,
        policy_version text,
        policy_accepted_at timestamptz,
        onboarded_at timestamptz,
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL,
        last_authenticated_at timestamptz NOT NULL,
        CONSTRAINT users_onboarding_ck CHECK (
          onboarded_at IS NULL OR (
            display_name IS NOT NULL AND adult_declared_at IS NOT NULL
            AND policy_version IS NOT NULL AND policy_accepted_at IS NOT NULL
          )
        )
      )
    `);
    await queryRunner.query(`
      CREATE TABLE auth_identities (
        id uuid PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        provider text NOT NULL CHECK (provider IN ('google', 'apple')),
        issuer text NOT NULL,
        subject text NOT NULL,
        revocation_credential bytea,
        created_at timestamptz NOT NULL,
        last_used_at timestamptz NOT NULL,
        CONSTRAINT auth_identities_issuer_subject_uq UNIQUE (issuer, subject),
        CONSTRAINT auth_identities_user_provider_uq UNIQUE (user_id, provider)
      )
    `);
    await queryRunner.query(`
      CREATE TABLE auth_transactions (
        id uuid PRIMARY KEY,
        provider text NOT NULL,
        action text NOT NULL CHECK (action IN ('sign-in', 'link')),
        actor_user_id uuid REFERENCES users (id) ON DELETE CASCADE,
        installation_hash text NOT NULL,
        platform text NOT NULL CHECK (platform IN ('android', 'ios')),
        nonce_hash text NOT NULL,
        challenge_hash text NOT NULL,
        created_at timestamptz NOT NULL,
        expires_at timestamptz NOT NULL,
        consumed_at timestamptz
      )
    `);
    await queryRunner.query(
      'CREATE INDEX auth_transactions_expires_idx ON auth_transactions (expires_at)',
    );
    await queryRunner.query(`
      CREATE TABLE auth_sessions (
        id uuid PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        identity_id uuid REFERENCES auth_identities (id) ON DELETE SET NULL,
        installation_hash text NOT NULL,
        platform text NOT NULL CHECK (platform IN ('android', 'ios')),
        created_at timestamptz NOT NULL,
        last_used_at timestamptz NOT NULL,
        absolute_expires_at timestamptz NOT NULL,
        revoked_at timestamptz,
        revoked_reason text
      )
    `);
    await queryRunner.query(
      'CREATE INDEX auth_sessions_user_idx ON auth_sessions (user_id) WHERE revoked_at IS NULL',
    );
    await queryRunner.query(`
      CREATE TABLE refresh_tokens (
        id uuid PRIMARY KEY,
        session_id uuid NOT NULL REFERENCES auth_sessions (id) ON DELETE CASCADE,
        token_hash text NOT NULL UNIQUE,
        created_at timestamptz NOT NULL,
        expires_at timestamptz NOT NULL,
        consumed_at timestamptz
      )
    `);
    await queryRunner.query(
      'CREATE INDEX refresh_tokens_session_idx ON refresh_tokens (session_id)',
    );
    await queryRunner.query(`
      CREATE TABLE auth_throttle_buckets (
        bucket text PRIMARY KEY,
        window_started_at timestamptz NOT NULL,
        hits integer NOT NULL
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of [
      'auth_throttle_buckets',
      'refresh_tokens',
      'auth_sessions',
      'auth_transactions',
      'auth_identities',
      'users',
    ]) {
      await queryRunner.query(`DROP TABLE ${table}`);
    }
  }
}
