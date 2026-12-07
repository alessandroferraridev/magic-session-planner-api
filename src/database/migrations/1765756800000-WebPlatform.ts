import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Web target (web.md): auth transactions and application sessions can come
 * from the web app. Push devices stay Android/iOS (no web push).
 */
export class WebPlatform1765756800000 implements MigrationInterface {
  name = 'WebPlatform1765756800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['auth_transactions', 'auth_sessions']) {
      await queryRunner.query(`
        ALTER TABLE ${table}
          DROP CONSTRAINT ${table}_platform_check,
          ADD CONSTRAINT ${table}_platform_check
            CHECK (platform IN ('android', 'ios', 'web'))`);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Web sessions and transactions cannot be represented before this
    // migration: revoke-by-deletion keeps the constraint restorable.
    await queryRunner.query(
      `DELETE FROM auth_transactions WHERE platform = 'web'`,
    );
    await queryRunner.query(`DELETE FROM auth_sessions WHERE platform = 'web'`);
    for (const table of ['auth_transactions', 'auth_sessions']) {
      await queryRunner.query(`
        ALTER TABLE ${table}
          DROP CONSTRAINT ${table}_platform_check,
          ADD CONSTRAINT ${table}_platform_check
            CHECK (platform IN ('android', 'ios'))`);
    }
  }
}
