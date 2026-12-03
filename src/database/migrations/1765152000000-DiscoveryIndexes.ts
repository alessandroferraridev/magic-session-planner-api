import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Discovery facets (data-and-api.md "Contract rules"): primary/base format
 * codes, families and modifiers. City proximity already uses the GiST index on
 * cities.centroid and the partial (city_id, starts_at) index on published
 * sessions.
 */
export class DiscoveryIndexes1765152000000 implements MigrationInterface {
  name = 'DiscoveryIndexes1765152000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX session_formats_base_idx ON session_formats (base_code) WHERE base_code IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX session_formats_families_gin ON session_formats USING gin (families)`,
    );
    await queryRunner.query(
      `CREATE INDEX session_formats_modifiers_gin ON session_formats USING gin (modifier_codes)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX session_formats_modifiers_gin`);
    await queryRunner.query(`DROP INDEX session_formats_families_gin`);
    await queryRunner.query(`DROP INDEX session_formats_base_idx`);
  }
}
