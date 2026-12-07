import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Session games and scoreboard (docs scoreboard.md "Data model"): guests,
 * games, sides (one life total each), side members, commander damage and
 * adjustment receipts that make counter batches idempotent.
 */
export class SessionScoreboard1765843200000 implements MigrationInterface {
  name = 'SessionScoreboard1765843200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE session_guests (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        session_id uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
        display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 2 AND 40),
        created_by uuid REFERENCES users (id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL
      )`);
    await queryRunner.query(
      `CREATE INDEX session_guests_session_idx ON session_guests (session_id, created_at, id)`,
    );
    await queryRunner.query(`
      CREATE TABLE session_games (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        session_id uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
        number int NOT NULL CHECK (number BETWEEN 1 AND 30),
        status text NOT NULL DEFAULT 'in_progress'
          CHECK (status IN ('in_progress', 'finished', 'void')),
        starting_life int NOT NULL CHECK (starting_life BETWEEN 1 AND 999),
        commander_damage boolean NOT NULL,
        adjusted boolean NOT NULL DEFAULT false,
        version int NOT NULL DEFAULT 1,
        created_by uuid REFERENCES users (id) ON DELETE SET NULL,
        creation_key text NOT NULL,
        creation_digest text NOT NULL,
        started_at timestamptz NOT NULL,
        finished_at timestamptz,
        updated_at timestamptz NOT NULL,
        CONSTRAINT session_games_number_uq UNIQUE (session_id, number),
        CONSTRAINT session_games_key_uq UNIQUE (session_id, creation_key)
      )`);
    await queryRunner.query(`
      CREATE TABLE game_sides (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        game_id uuid NOT NULL REFERENCES session_games (id) ON DELETE CASCADE,
        position int NOT NULL CHECK (position BETWEEN 0 AND 7),
        label text CHECK (label IS NULL OR char_length(label) BETWEEN 1 AND 40),
        life int NOT NULL CHECK (life BETWEEN -999 AND 9999),
        poison int NOT NULL DEFAULT 0 CHECK (poison BETWEEN 0 AND 99),
        placement int CHECK (placement IS NULL OR placement BETWEEN 1 AND 8),
        CONSTRAINT game_sides_position_uq UNIQUE (game_id, position)
      )`);
    await queryRunner.query(`
      CREATE TABLE game_side_members (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        game_id uuid NOT NULL REFERENCES session_games (id) ON DELETE CASCADE,
        side_id uuid NOT NULL REFERENCES game_sides (id) ON DELETE CASCADE,
        position int NOT NULL CHECK (position BETWEEN 0 AND 15),
        -- Purged accounts become "Deleted player" (both references null).
        user_id uuid REFERENCES users (id) ON DELETE SET NULL,
        guest_id uuid REFERENCES session_guests (id) ON DELETE CASCADE,
        -- Account name when the game was created; null for guests and once redacted.
        display_name text,
        CHECK (num_nonnulls(user_id, guest_id) <= 1),
        CONSTRAINT game_side_members_user_uq UNIQUE (game_id, user_id),
        CONSTRAINT game_side_members_guest_uq UNIQUE (game_id, guest_id)
      )`);
    await queryRunner.query(
      `CREATE INDEX game_side_members_guest_idx ON game_side_members (guest_id) WHERE guest_id IS NOT NULL`,
    );
    await queryRunner.query(`
      CREATE TABLE game_commander_damage (
        game_id uuid NOT NULL REFERENCES session_games (id) ON DELETE CASCADE,
        source_member_id uuid NOT NULL REFERENCES game_side_members (id) ON DELETE CASCADE,
        target_side_id uuid NOT NULL REFERENCES game_sides (id) ON DELETE CASCADE,
        amount int NOT NULL CHECK (amount BETWEEN 0 AND 99),
        PRIMARY KEY (source_member_id, target_side_id)
      )`);
    await queryRunner.query(`
      CREATE TABLE game_adjustments (
        game_id uuid NOT NULL REFERENCES session_games (id) ON DELETE CASCADE,
        operation_id uuid NOT NULL,
        actor_id uuid REFERENCES users (id) ON DELETE SET NULL,
        applied_at timestamptz NOT NULL,
        PRIMARY KEY (game_id, operation_id)
      )`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE game_adjustments`);
    await queryRunner.query(`DROP TABLE game_commander_damage`);
    await queryRunner.query(`DROP TABLE game_side_members`);
    await queryRunner.query(`DROP TABLE game_sides`);
    await queryRunner.query(`DROP TABLE session_games`);
    await queryRunner.query(`DROP TABLE session_guests`);
  }
}
