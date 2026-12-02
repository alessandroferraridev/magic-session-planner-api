import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Private, operator-reviewed format catalogue suggestions (formats.md
 * "Custom and future formats"). Suggestions never create global codes;
 * unresolved ones expire 90 days after submission.
 */
export class CreateFormatSuggestions1764979200000 implements MigrationInterface {
  name = 'CreateFormatSuggestions1764979200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE format_suggestions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        submitter_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
        authority_reference text
          CHECK (char_length(authority_reference) <= 200),
        rationale text NOT NULL CHECK (char_length(rationale) BETWEEN 2 AND 1000),
        state text NOT NULL DEFAULT 'pending'
          CHECK (state IN ('pending', 'reviewing', 'accepted', 'rejected', 'expired')),
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL,
        expires_at timestamptz NOT NULL
      )`);
    await queryRunner.query(
      `CREATE INDEX format_suggestions_submitter_idx
         ON format_suggestions (submitter_id, state)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE format_suggestions`);
  }
}
