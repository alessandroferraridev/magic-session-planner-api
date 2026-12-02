import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Canonical cities and owner-managed venues (data-and-api.md, architecture.md
 * "Geographic search"). A city is the shared, provider-identified discovery
 * point; a venue's exact address and point live in a separate owner-only
 * table, protected equally for public spaces and private homes.
 */
export class CreatePlaces1764892800000 implements MigrationInterface {
  name = 'CreatePlaces1764892800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE cities (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        provider text NOT NULL CHECK (provider IN ('geoapify', 'controlled')),
        provider_place_id text NOT NULL
          CHECK (char_length(provider_place_id) BETWEEN 1 AND 200),
        name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
        country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
        timezone text NOT NULL CHECK (char_length(timezone) BETWEEN 1 AND 64),
        centroid geography(Point, 4326) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (provider, provider_place_id)
      )`);
    await queryRunner.query(
      `CREATE INDEX cities_centroid_gist ON cities USING gist (centroid)`,
    );
    await queryRunner.query(`
      CREATE TABLE venues (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
        category text NOT NULL
          CHECK (category IN ('public_space', 'private_home')),
        city_id uuid NOT NULL REFERENCES cities(id),
        timezone text NOT NULL CHECK (char_length(timezone) BETWEEN 1 AND 64),
        accessibility_notes text
          CHECK (char_length(accessibility_notes) <= 500),
        revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(
      `CREATE INDEX venues_owner_idx ON venues (owner_id, created_at)`,
    );
    await queryRunner.query(`
      CREATE TABLE venue_locations (
        venue_id uuid PRIMARY KEY REFERENCES venues(id) ON DELETE CASCADE,
        revision integer NOT NULL CHECK (revision >= 1),
        address text NOT NULL CHECK (char_length(address) BETWEEN 1 AND 500),
        point geography(Point, 4326) NOT NULL
      )`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE venue_locations`);
    await queryRunner.query(`DROP TABLE venues`);
    await queryRunner.query(`DROP TABLE cities`);
  }
}
