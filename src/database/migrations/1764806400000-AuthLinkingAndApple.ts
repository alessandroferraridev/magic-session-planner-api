import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Identity linking/unlinking proofs and the Apple browser flow
 * (authentication.md): link/unlink transactions, the identity verified by a
 * browser callback with its 60-second completion code (hash only), and
 * retryable provider grant revocations holding encrypted credentials.
 */
export class AuthLinkingAndApple1764806400000 implements MigrationInterface {
  name = 'AuthLinkingAndApple1764806400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE auth_transactions
        DROP CONSTRAINT IF EXISTS auth_transactions_action_check,
        ADD CONSTRAINT auth_transactions_action_check
          CHECK (action IN ('sign-in', 'link', 'unlink')),
        ADD COLUMN verified_provider text,
        ADD COLUMN verified_issuer text,
        ADD COLUMN verified_subject text,
        ADD COLUMN verified_at timestamptz,
        ADD COLUMN provider_credential bytea,
        ADD COLUMN completion_code_hash text,
        ADD COLUMN completion_expires_at timestamptz,
        ADD CONSTRAINT auth_transactions_verified_ck CHECK (
          (verified_provider IS NULL) = (verified_subject IS NULL)
          AND (verified_provider IS NULL) = (completion_code_hash IS NULL)
        ),
        ADD CONSTRAINT auth_transactions_actor_ck CHECK (
          (action = 'sign-in') = (actor_user_id IS NULL)
        )
    `);
    await queryRunner.query(`
      CREATE TABLE provider_revocations (
        id uuid PRIMARY KEY,
        provider text NOT NULL CHECK (provider IN ('apple')),
        credential bytea NOT NULL,
        created_at timestamptz NOT NULL,
        attempts integer NOT NULL DEFAULT 0,
        next_attempt_at timestamptz NOT NULL,
        last_error text
      )
    `);
    await queryRunner.query(
      'CREATE INDEX provider_revocations_due_idx ON provider_revocations (next_attempt_at)',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE provider_revocations');
    await queryRunner.query(
      `DELETE FROM auth_transactions WHERE action = 'unlink'`,
    );
    await queryRunner.query(`
      ALTER TABLE auth_transactions
        DROP CONSTRAINT auth_transactions_actor_ck,
        DROP CONSTRAINT auth_transactions_verified_ck,
        DROP COLUMN completion_expires_at,
        DROP COLUMN completion_code_hash,
        DROP COLUMN provider_credential,
        DROP COLUMN verified_at,
        DROP COLUMN verified_subject,
        DROP COLUMN verified_issuer,
        DROP COLUMN verified_provider,
        DROP CONSTRAINT auth_transactions_action_check,
        ADD CONSTRAINT auth_transactions_action_check
          CHECK (action IN ('sign-in', 'link'))
    `);
  }
}
