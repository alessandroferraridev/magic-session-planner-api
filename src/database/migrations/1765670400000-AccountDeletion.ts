import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Account deletion (data-and-api.md DeletionRequest): a fresh-proof `delete`
 * auth transaction and the deletion ledger. Ledger rows have no foreign key,
 * so they outlive the purged account (restore drills replay them).
 */
export class AccountDeletion1765670400000 implements MigrationInterface {
  name = 'AccountDeletion1765670400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE auth_transactions
        DROP CONSTRAINT auth_transactions_action_check,
        ADD CONSTRAINT auth_transactions_action_check
          CHECK (action IN ('sign-in', 'link', 'unlink', 'delete'))`);
    await queryRunner.query(`
      CREATE TABLE deletion_requests (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL UNIQUE,
        requested_at timestamptz NOT NULL,
        effects_committed_at timestamptz NOT NULL,
        purged_at timestamptz
      )`);
    await queryRunner.query(
      `CREATE INDEX deletion_requests_pending_idx ON deletion_requests (requested_at) WHERE purged_at IS NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE deletion_requests`);
    await queryRunner.query(
      `DELETE FROM auth_transactions WHERE action = 'delete'`,
    );
    await queryRunner.query(`
      ALTER TABLE auth_transactions
        DROP CONSTRAINT auth_transactions_action_check,
        ADD CONSTRAINT auth_transactions_action_check
          CHECK (action IN ('sign-in', 'link', 'unlink'))`);
  }
}
