import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { AUTH_CLOCK } from '../auth/auth-clock.js';
import { keyedHash } from '../auth/auth-crypto.js';
import { AuthKeysService } from '../auth/auth-keys.service.js';
import { rateLimited } from '../auth/auth-proofs.service.js';
import { hit, type ThrottleRule } from '../auth/throttle.js';
import type { Sql } from '../commands/command-store.js';
import { listForActor } from '../commands/user-command-execution.js';
import { UserCommandsService } from '../commands/user-commands.service.js';
import { typeormTransactionRunner } from '../commands/typeorm-transaction.js';
import {
  ApiException,
  ErrorCode,
  defaultMessage,
} from '../common/errors/api-error.js';
import { DatabaseConnection } from '../database/database-connection.js';
import { listMine } from '../sessions/sessions-store.js';
import { sessionCard } from '../sessions/sessions.service.js';
import * as inbox from './notifications-store.js';
import type {
  InboxPageDto,
  InboxQueryDto,
  NotificationDto,
  ReadResultDto,
  SnapshotDto,
} from './notifications.dto.js';

export const SNAPSHOT_INBOX_SIZE = 50;

/** data-and-api.md "Validation and admission limits". */
export const SYNC_THROTTLES = {
  snapshotUser: { limit: 6, windowMs: 60_000 },
  snapshotIp: { limit: 20, windowMs: 60_000 },
  readUser: { limit: 60, windowMs: 60_000 },
  readIp: { limit: 120, windowMs: 60_000 },
  writeUser: { limit: 30, windowMs: 60_000 },
  writeIp: { limit: 60, windowMs: 60_000 },
} as const satisfies Record<string, ThrottleRule>;

export function toNotification(row: inbox.NotificationRow): NotificationDto {
  return {
    id: row.id,
    eventId: row.event_id,
    revision: Number(row.read_revision ?? row.revision),
    type: row.type,
    session: row.payload.session,
    actorName: row.payload.actorName,
    createdAt: row.created_at.toISOString(),
    readAt: row.read_at ? row.read_at.toISOString() : null,
  };
}

/**
 * Entry/re-entry reconciliation and the authoritative inbox
 * (delivery-and-recovery.md "Snapshot and event merge"). These are explicit
 * reads only: nothing here is meant to be called on a timer or per push.
 */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly database: DatabaseConnection,
    private readonly keys: AuthKeysService,
    private readonly commands: UserCommandsService,
    @Inject(AUTH_CLOCK) private readonly clock: () => Date,
  ) {}

  private async transaction() {
    return typeormTransactionRunner(await this.database.ensureInitialized());
  }

  /** Throttles commit on their own, before the read itself. */
  private async admit(buckets: [string, ThrottleRule][]) {
    const transaction = await this.transaction();
    await transaction(async (tx) => {
      const now = this.clock();
      for (const [bucket, rule] of buckets) {
        const result = await hit(tx, bucket, rule, now);
        if (!result.allowed) throw rateLimited(result.retryAfterSeconds);
      }
    });
  }

  private ip(ip: string) {
    return keyedHash(this.keys.hashKey, `ip:${ip}`);
  }

  async snapshot(userId: string, ip: string): Promise<SnapshotDto> {
    await this.admit([
      [`snapshot:user:${userId}`, SYNC_THROTTLES.snapshotUser],
      [`snapshot:ip:${this.ip(ip)}`, SYNC_THROTTLES.snapshotIp],
    ]);
    const transaction = await this.transaction();
    return transaction(async (tx) => {
      // One consistent view: the watermark and every list below agree.
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      const now = this.clock();
      const watermark = await inbox.currentRevision(tx, userId);
      // Sequential: one transaction runs on one connection.
      const hosted = await listMine(tx, userId, 'hosted', false, now);
      const requested = await listMine(tx, userId, 'requested', false, now);
      const confirmed = await listMine(tx, userId, 'confirmed', false, now);
      return {
        serverTime: now.toISOString(),
        userId,
        watermark,
        hosted: hosted.map((r) => sessionCard(r, 'host')),
        requested: requested.map((r) => sessionCard(r, 'requester')),
        confirmed: confirmed.map((r) => sessionCard(r, 'participant')),
        operations: (await listForActor(tx, userId, watermark)).map((op) =>
          this.commands.toDto(op),
        ),
        inbox: await this.page(
          tx,
          userId,
          SNAPSHOT_INBOX_SIZE,
          null,
          watermark,
        ),
      };
    });
  }

  private async page(
    tx: Sql,
    userId: string,
    limit: number,
    before: inbox.InboxCursor | null,
    watermark: number | null,
  ): Promise<InboxPageDto> {
    const rows = await inbox.listInbox(
      tx,
      userId,
      limit + 1,
      before,
      watermark,
    );
    const items = rows.slice(0, limit);
    const last = items[items.length - 1];
    return {
      items: items.map(toNotification),
      unreadCount: await inbox.unreadCount(tx, userId),
      nextCursor: rows.length > limit && last ? inbox.encodeCursor(last) : null,
    };
  }

  async list(
    userId: string,
    ip: string,
    query: InboxQueryDto,
  ): Promise<InboxPageDto> {
    await this.admit([
      [`read:user:${userId}`, SYNC_THROTTLES.readUser],
      [`read:ip:${this.ip(ip)}`, SYNC_THROTTLES.readIp],
    ]);
    let before: inbox.InboxCursor | null = null;
    if (query.before !== undefined) {
      before = inbox.decodeCursor(query.before);
      if (!before)
        throw new ApiException(
          ErrorCode.VALIDATION_FAILED,
          HttpStatus.BAD_REQUEST,
          defaultMessage(ErrorCode.VALIDATION_FAILED),
          [{ field: 'before', constraints: ['cursor'] }],
        );
    }
    const transaction = await this.transaction();
    return transaction((tx) =>
      this.page(tx, userId, query.limit ?? 20, before, null),
    );
  }

  async markRead(
    userId: string,
    ip: string,
    id: string,
  ): Promise<ReadResultDto> {
    await this.admit([
      [`write:user:${userId}`, SYNC_THROTTLES.writeUser],
      [`write:ip:${this.ip(ip)}`, SYNC_THROTTLES.writeIp],
    ]);
    const transaction = await this.transaction();
    return transaction(async (tx) => {
      const row = await inbox.markRead(tx, userId, id, this.clock());
      if (!row)
        throw new ApiException(
          ErrorCode.NOT_FOUND,
          HttpStatus.NOT_FOUND,
          defaultMessage(ErrorCode.NOT_FOUND),
        );
      return {
        notification: toNotification(row),
        unreadCount: await inbox.unreadCount(tx, userId),
      };
    });
  }
}
