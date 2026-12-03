import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Directed user blocks (data-and-api.md UserBlock, product-scope.md
 * "Account deletion and safety") and the generic `membership.ended`
 * notification sent when a block or an unavailable account removes someone
 * from a game, without naming who caused it.
 */
export class UserBlocks1765584000000 implements MigrationInterface {
  name = 'UserBlocks1765584000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE user_blocks (
        owner_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        blocked_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL,
        PRIMARY KEY (owner_id, blocked_id),
        CHECK (owner_id <> blocked_id)
      )`);
    await queryRunner.query(
      `CREATE INDEX user_blocks_blocked_idx ON user_blocks (blocked_id, owner_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX user_blocks_owner_page_idx ON user_blocks (owner_id, created_at DESC, blocked_id DESC)`,
    );
    await queryRunner.query(
      `ALTER TABLE notifications DROP CONSTRAINT notifications_type_check`,
    );
    await queryRunner.query(`
      ALTER TABLE notifications ADD CONSTRAINT notifications_type_check CHECK (type IN (
        'request.received', 'request.approved', 'request.rejected',
        'request.withdrawn', 'session.updated', 'session.cancelled',
        'membership.ended'))`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM notifications WHERE type = 'membership.ended'`,
    );
    await queryRunner.query(
      `ALTER TABLE notifications DROP CONSTRAINT notifications_type_check`,
    );
    await queryRunner.query(`
      ALTER TABLE notifications ADD CONSTRAINT notifications_type_check CHECK (type IN (
        'request.received', 'request.approved', 'request.rejected',
        'request.withdrawn', 'session.updated', 'session.cancelled'))`);
    await queryRunner.query(`DROP TABLE user_blocks`);
  }
}
