import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Hosted sessions (data-and-api.md "Main entities"): the session with its
 * city-level discovery reference, a separately protected exact location
 * snapshot, the immutable format snapshot, planned groups, participation and
 * host-controlled assignments. Capacity counts humans (1-16); confirmed
 * players are derived from approved participation rows.
 */
export class CreateSessions1765065600000 implements MigrationInterface {
  name = 'CreateSessions1765065600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        host_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        host_participates boolean NOT NULL DEFAULT true,
        venue_id uuid REFERENCES venues(id) ON DELETE SET NULL,
        city_id uuid REFERENCES cities(id),
        title text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 80),
        description text CHECK (char_length(description) <= 2000),
        play_language text NOT NULL CHECK (char_length(play_language) BETWEEN 2 AND 35),
        play_style_notes text CHECK (char_length(play_style_notes) <= 500),
        accessibility_notes text CHECK (char_length(accessibility_notes) <= 500),
        starts_at timestamptz NOT NULL,
        ends_at timestamptz NOT NULL,
        timezone text NOT NULL CHECK (char_length(timezone) BETWEEN 1 AND 64),
        capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 16),
        lifecycle text NOT NULL DEFAULT 'draft'
          CHECK (lifecycle IN ('draft', 'published', 'cancelled', 'completed')),
        version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
        completion_generation integer NOT NULL DEFAULT 1,
        cancel_reason text CHECK (cancel_reason IN ('HOST_CANCELLED', 'HOST_UNAVAILABLE')),
        creation_key uuid NOT NULL,
        creation_digest text NOT NULL,
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL,
        published_at timestamptz,
        cancelled_at timestamptz,
        CONSTRAINT sessions_time_ck CHECK (
          ends_at > starts_at AND ends_at - starts_at <= interval '24 hours'
        ),
        CONSTRAINT sessions_published_city_ck CHECK (
          lifecycle = 'draft' OR city_id IS NOT NULL
        ),
        UNIQUE (host_id, creation_key)
      )`);
    await queryRunner.query(
      `CREATE INDEX sessions_starts_idx ON sessions (lifecycle, starts_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX sessions_host_idx ON sessions (host_id, lifecycle, starts_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX sessions_city_idx ON sessions (city_id, starts_at) WHERE lifecycle = 'published'`,
    );

    await queryRunner.query(`
      CREATE TABLE session_locations (
        session_id uuid PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        venue_name text NOT NULL CHECK (char_length(venue_name) BETWEEN 2 AND 80),
        venue_category text NOT NULL
          CHECK (venue_category IN ('public_space', 'private_home')),
        venue_revision integer,
        address text NOT NULL CHECK (char_length(address) BETWEEN 1 AND 500),
        point geography(Point, 4326) NOT NULL
      )`);

    await queryRunner.query(`
      CREATE TABLE session_formats (
        session_id uuid PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        format_code text NOT NULL,
        format_revision text NOT NULL,
        profile_code text NOT NULL,
        schema_version integer NOT NULL,
        medium text NOT NULL CHECK (medium IN ('paper', 'device-play')),
        play_intent text NOT NULL
          CHECK (play_intent IN ('learning', 'casual', 'tuned', 'competitive')),
        base_code text,
        modifier_codes text[] NOT NULL DEFAULT '{}',
        families text[] NOT NULL DEFAULT '{}',
        custom_label text,
        selection jsonb NOT NULL,
        CONSTRAINT session_formats_size_ck CHECK (octet_length(selection::text) <= 8192)
      )`);
    await queryRunner.query(
      `CREATE INDEX session_formats_codes_idx ON session_formats (format_code, base_code)`,
    );

    await queryRunner.query(`
      CREATE TABLE session_groups (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        group_index integer NOT NULL CHECK (group_index BETWEEN 1 AND 16),
        size integer NOT NULL CHECK (size BETWEEN 1 AND 16),
        teams jsonb NOT NULL DEFAULT '[]',
        roles jsonb NOT NULL DEFAULT '[]',
        UNIQUE (session_id, group_index)
      )`);

    await queryRunner.query(`
      CREATE TABLE participations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status text NOT NULL
          CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
        is_host boolean NOT NULL DEFAULT false,
        requested_at timestamptz NOT NULL,
        decided_at timestamptz,
        decided_by uuid REFERENCES users(id) ON DELETE SET NULL,
        UNIQUE (session_id, user_id)
      )`);
    await queryRunner.query(
      `CREATE INDEX participations_session_status_idx ON participations (session_id, status)`,
    );
    await queryRunner.query(
      `CREATE INDEX participations_user_status_idx ON participations (user_id, status)`,
    );

    await queryRunner.query(`
      CREATE TABLE participant_assignments (
        participation_id uuid PRIMARY KEY REFERENCES participations(id) ON DELETE CASCADE,
        session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        group_id uuid NOT NULL REFERENCES session_groups(id) ON DELETE CASCADE,
        team_index integer CHECK (team_index BETWEEN 1 AND 8),
        role text CHECK (char_length(role) BETWEEN 2 AND 40)
      )`);
    await queryRunner.query(
      `CREATE INDEX participant_assignments_group_idx ON participant_assignments (group_id)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE participant_assignments`);
    await queryRunner.query(`DROP TABLE participations`);
    await queryRunner.query(`DROP TABLE session_groups`);
    await queryRunner.query(`DROP TABLE session_formats`);
    await queryRunner.query(`DROP TABLE session_locations`);
    await queryRunner.query(`DROP TABLE sessions`);
  }
}
