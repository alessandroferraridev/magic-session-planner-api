import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Seat requests (data-and-api.md "Participation transitions"): optional
 * group/team/role preferences recorded with a pending request. They are
 * preferences only; the host decides the actual assignment.
 */
export class ParticipationRequests1765238400000 implements MigrationInterface {
  name = 'ParticipationRequests1765238400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE participations
        ADD COLUMN preferred_group_index integer
          CHECK (preferred_group_index BETWEEN 1 AND 16),
        ADD COLUMN preferred_team_index integer
          CHECK (preferred_team_index BETWEEN 1 AND 8),
        ADD COLUMN preferred_role text
          CHECK (char_length(preferred_role) BETWEEN 2 AND 40)`);
    await queryRunner.query(
      `CREATE INDEX participations_pending_idx ON participations (session_id, requested_at)
        WHERE status = 'pending'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX participations_pending_idx`);
    await queryRunner.query(`
      ALTER TABLE participations
        DROP COLUMN preferred_role,
        DROP COLUMN preferred_team_index,
        DROP COLUMN preferred_group_index`);
  }
}
