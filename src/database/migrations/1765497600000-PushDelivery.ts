import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Push devices and bounded delivery diagnostics (delivery-and-recovery.md
 * "Bounded push execution", operations.md retention). A device belongs to
 * exactly one installation, bound to the auth session that registered it:
 * logout or session revocation removes the association. Deliveries record
 * per-device ticket/receipt state for at most seven days; the inbox and
 * command outcomes stay authoritative. Commands remember the event IDs they
 * created so their pushes can be dispatched after commit.
 */
export class PushDelivery1765497600000 implements MigrationInterface {
  name = 'PushDelivery1765497600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE push_devices (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        auth_session_id uuid NOT NULL REFERENCES auth_sessions (id) ON DELETE CASCADE,
        installation_hash text NOT NULL UNIQUE,
        token text NOT NULL UNIQUE CHECK (char_length(token) BETWEEN 1 AND 200),
        platform text NOT NULL CHECK (platform IN ('android', 'ios')),
        enabled boolean NOT NULL,
        disabled_reason text CHECK (disabled_reason IN ('DeviceNotRegistered')),
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL,
        last_seen_at timestamptz NOT NULL
      )`);
    await queryRunner.query(
      `CREATE INDEX push_devices_user_idx ON push_devices (user_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX push_devices_session_idx ON push_devices (auth_session_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX push_devices_seen_idx ON push_devices (last_seen_at)`,
    );
    await queryRunner.query(`
      CREATE TABLE push_deliveries (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        device_id uuid NOT NULL REFERENCES push_devices (id) ON DELETE CASCADE,
        notification_id uuid REFERENCES notifications (id) ON DELETE CASCADE,
        operation_id uuid,
        status text NOT NULL
          CHECK (status IN ('pending', 'sent', 'delivered', 'failed', 'unknown')),
        attempts integer NOT NULL DEFAULT 0,
        ticket_id text,
        error_code text,
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL,
        CHECK ((notification_id IS NULL) <> (operation_id IS NULL))
      )`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX push_deliveries_notification_uq
         ON push_deliveries (notification_id, device_id) WHERE notification_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX push_deliveries_operation_uq
         ON push_deliveries (operation_id, device_id) WHERE operation_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX push_deliveries_created_idx ON push_deliveries (created_at)`,
    );
    await queryRunner.query(
      `ALTER TABLE command_operations ADD COLUMN event_ids uuid[]`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE command_operations DROP COLUMN event_ids`,
    );
    await queryRunner.query(`DROP TABLE push_deliveries`);
    await queryRunner.query(`DROP TABLE push_devices`);
  }
}
