import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Business commands on the durable protocol (delivery-and-recovery.md):
 * the target resource (to supersede a player's queued requests on
 * withdrawal) and the actor's sync revision of the terminal outcome event.
 * Business actors are user IDs in actor_key; the prototype keeps its own.
 */
export class UserCommands1765411200000 implements MigrationInterface {
  name = 'UserCommands1765411200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE command_operations
        ADD COLUMN target_id uuid,
        ADD COLUMN sync_revision bigint`);
    await queryRunner.query(
      `CREATE INDEX command_operations_actor_idx ON command_operations (actor_key, prepared_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX command_operations_open_idx ON command_operations (actor_key, target_id)
        WHERE status IN ('prepared', 'queued', 'running')`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX command_operations_open_idx`);
    await queryRunner.query(`DROP INDEX command_operations_actor_idx`);
    await queryRunner.query(`
      ALTER TABLE command_operations DROP COLUMN sync_revision, DROP COLUMN target_id`);
  }
}
