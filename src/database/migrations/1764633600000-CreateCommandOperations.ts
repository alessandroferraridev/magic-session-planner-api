import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Durable command receipts (delivery-and-recovery.md) and the prototype's
 * observable business effect. `actor_key` becomes a users FK once identity
 * exists (roadmap step 2); the probe uses a fixed synthetic actor.
 */
export class CreateCommandOperations1764633600000 implements MigrationInterface {
  name = 'CreateCommandOperations1764633600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE command_operations (
        id uuid PRIMARY KEY,
        actor_key text NOT NULL,
        idempotency_key uuid NOT NULL,
        action text NOT NULL,
        request_digest text NOT NULL,
        status text NOT NULL
          CHECK (status IN ('prepared', 'queued', 'running', 'succeeded', 'rejected', 'expired')),
        revision integer NOT NULL DEFAULT 1,
        run_id text,
        input jsonb,
        result jsonb,
        error_code text,
        prepared_at timestamptz NOT NULL,
        accepted_at timestamptz,
        execution_deadline_at timestamptz NOT NULL,
        completed_at timestamptz,
        CONSTRAINT command_operations_actor_key_uq UNIQUE (actor_key, idempotency_key),
        CONSTRAINT command_operations_terminal_ck
          CHECK ((status IN ('succeeded', 'rejected', 'expired')) = (completed_at IS NOT NULL)),
        CONSTRAINT command_operations_terminal_input_ck
          CHECK (completed_at IS NULL OR input IS NULL)
      )
    `);
    await queryRunner.query(`
      CREATE TABLE probe_effects (
        operation_id uuid PRIMARY KEY REFERENCES command_operations (id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE probe_effects');
    await queryRunner.query('DROP TABLE command_operations');
  }
}
