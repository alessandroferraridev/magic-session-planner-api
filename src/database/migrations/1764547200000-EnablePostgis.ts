import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Installs PostGIS, required by geographic discovery (city centroids). */
export class EnablePostgis1764547200000 implements MigrationInterface {
  name = 'EnablePostgis1764547200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('CREATE EXTENSION IF NOT EXISTS postgis');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP EXTENSION IF EXISTS postgis');
  }
}
