import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * In-app notifications and per-recipient sync revisions
 * (delivery-and-recovery.md "Notification contract"). The inbox is the
 * authoritative record; push delivery (later) is best effort on top of it.
 * Payloads hold safe projections only: never an address, venue or credential.
 */
export class NotificationsAndSync1765324800000 implements MigrationInterface {
  name = 'NotificationsAndSync1765324800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE user_sync_cursors (
        user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0)
      )`);
    await queryRunner.query(`
      CREATE TABLE notifications (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        recipient_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        event_id uuid NOT NULL,
        revision bigint NOT NULL,
        session_id uuid REFERENCES sessions(id) ON DELETE SET NULL,
        type text NOT NULL CHECK (type IN (
          'request.received', 'request.approved', 'request.rejected',
          'request.withdrawn', 'session.updated', 'session.cancelled')),
        payload jsonb NOT NULL CHECK (octet_length(payload::text) <= 2048),
        created_at timestamptz NOT NULL,
        read_at timestamptz,
        read_revision bigint,
        UNIQUE (recipient_id, event_id)
      )`);
    await queryRunner.query(
      `CREATE INDEX notifications_inbox_idx ON notifications (recipient_id, created_at DESC, id DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX notifications_unread_idx ON notifications (recipient_id) WHERE read_at IS NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE notifications`);
    await queryRunner.query(`DROP TABLE user_sync_cursors`);
  }
}
