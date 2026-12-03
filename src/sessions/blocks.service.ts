import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { AUTH_CLOCK } from '../auth/auth-clock.js';
import type { ThrottleRule } from '../auth/throttle.js';
import { ApiException, ErrorCode } from '../common/errors/api-error.js';
import { collectEvents } from '../notifications/event-sink.js';
import {
  decodeCursor,
  encodeCursor,
} from '../notifications/notifications-store.js';
import {
  PUSH_DISPATCHER,
  type PushDispatcher,
} from '../push/push-dispatcher.js';
import * as blocks from './blocks-core.js';
import type { BlockDto, BlockPageDto, BlockQueryDto } from './blocks.dto.js';
import { SESSION_THROTTLES, SessionsService } from './sessions.service.js';

/**
 * Safety blocks: immediate synchronous transactions on the safety bucket
 * (10/min per user, 30/min per IP), never ordinary write quotas.
 */
@Injectable()
export class BlocksService {
  constructor(
    private readonly sessions: SessionsService,
    @Inject(AUTH_CLOCK) private readonly clock: () => Date,
    @Inject(PUSH_DISPATCHER) private readonly push: PushDispatcher,
  ) {}

  private buckets(userId: string, ip: string): [string, ThrottleRule][] {
    return [
      [`safety:user:${userId}`, SESSION_THROTTLES.safetyUser],
      [`safety:ip:${this.sessions.ip(ip)}`, SESSION_THROTTLES.safetyIp],
    ];
  }

  async block(userId: string, ip: string, target: string): Promise<BlockDto> {
    const transaction = await this.sessions.transaction();
    const events = await transaction(async (tx) => {
      const collected = collectEvents(tx);
      const now = this.clock();
      await this.sessions.throttle(tx, this.buckets(userId, ip), now);
      await blocks.blockUser(tx, userId, target, now);
      return [...collected];
    });
    await this.push.dispatch({ eventIds: events });
    const page = await this.list(userId, null, 50, target);
    return page.items[0] as BlockDto;
  }

  async unblock(userId: string, ip: string, target: string): Promise<void> {
    const transaction = await this.sessions.transaction();
    await transaction(async (tx) => {
      const now = this.clock();
      await this.sessions.throttle(tx, this.buckets(userId, ip), now);
      await blocks.unblockUser(tx, userId, target);
    });
  }

  async page(
    userId: string,
    ip: string,
    query: BlockQueryDto,
  ): Promise<BlockPageDto> {
    await this.sessions.admitRead(userId, ip);
    const before = query.before ? decodeCursor(query.before) : null;
    if (query.before && !before)
      throw new ApiException(
        ErrorCode.VALIDATION_FAILED,
        HttpStatus.BAD_REQUEST,
        'Validation failed',
        [{ field: 'before', constraints: ['cursor'] }],
      );
    return this.list(userId, before, query.limit ?? 50);
  }

  private async list(
    userId: string,
    before: { createdAt: Date; id: string } | null,
    limit: number,
    only?: string,
  ): Promise<BlockPageDto> {
    const transaction = await this.sessions.transaction();
    const rows = await transaction((tx) =>
      blocks.listBlocks(tx, userId, only ? 500 : limit + 1, before),
    );
    const picked = only ? rows.filter((r) => r.blocked_id === only) : rows;
    const items = picked.slice(0, limit);
    const last = items.at(-1);
    return {
      items: items.map((r) => ({
        userId: r.blocked_id,
        displayName: r.display_name,
        blockedAt: r.created_at.toISOString(),
      })),
      nextCursor:
        !only && picked.length > limit && last
          ? encodeCursor({ created_at: last.created_at, id: last.blocked_id })
          : null,
    };
  }
}
