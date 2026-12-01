import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

/**
 * Owns the lazy connection lifecycle. The process starts (and liveness stays
 * green) even when the database is unreachable; connecting is retried on
 * demand, never by a background timer.
 */
@Injectable()
export class DatabaseConnection implements OnApplicationShutdown {
  private readonly logger = new Logger(DatabaseConnection.name);
  private pending?: Promise<DataSource>;

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async ensureInitialized(): Promise<DataSource> {
    if (this.dataSource.isInitialized) return this.dataSource;
    this.pending ??= this.dataSource.initialize().finally(() => {
      this.pending = undefined;
    });
    try {
      return await this.pending;
    } catch (error) {
      // Log the failure class only: driver messages can include host names.
      this.logger.warn(
        { errorName: (error as Error)?.name ?? 'Error' },
        'Database connection failed',
      );
      throw error;
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.dataSource.isInitialized) await this.dataSource.destroy();
  }
}
