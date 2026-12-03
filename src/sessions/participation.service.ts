import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { AUTH_CLOCK } from '../auth/auth-clock.js';
import * as authStore from '../auth/auth-store.js';
import type { Sql } from '../commands/command-store.js';
import {
  ApiException,
  ErrorCode,
  defaultMessage,
  type FieldError,
} from '../common/errors/api-error.js';
import * as store from './sessions-store.js';
import * as participation from './participation-store.js';
import type {
  AssignmentRequestDto,
  DecideRequestDto,
  ParticipantDto,
  ParticipantListDto,
  ParticipationResultDto,
  RequestSeatDto,
  SlotDto,
} from './participation.dto.js';
import type { SessionDto } from './sessions.dto.js';
import {
  SESSION_THROTTLES,
  SessionsService,
  slotView,
} from './sessions.service.js';
import { emitSessionEvent } from './session-events.js';
import { checkSlot, defaultSlot } from './slot-rules.js';

/** data-and-api.md "Validation and admission limits". */
export const PARTICIPATION_LIMITS = { pendingPerSession: 50 } as const;

const fail = (
  code: ErrorCode,
  status: HttpStatus,
  fieldErrors?: FieldError[],
) => new ApiException(code, status, defaultMessage(code), fieldErrors);

const notFound = () => fail(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND);
const conflict = (field: string, constraint: string) =>
  fail(ErrorCode.CONFLICT, HttpStatus.CONFLICT, [
    { field, constraints: [constraint] },
  ]);

/**
 * One-seat requests, withdrawal, host decisions and assignments
 * (data-and-api.md "Participation transitions" and "Prevent overbooking").
 * Every mutation follows the documented lock order: the actor's user row,
 * then the session row, then memberships. Capacity is recounted under the
 * session lock, so concurrent approvals can never overbook the last seat.
 */
@Injectable()
export class ParticipationService {
  constructor(
    private readonly sessions: SessionsService,
    @Inject(AUTH_CLOCK) private readonly clock: () => Date,
  ) {}

  /** Locks a session the actor does not own; drafts stay hidden. */
  private async lockVisible(tx: Sql, sessionId: string) {
    if (!(await store.lockSession(tx, sessionId))) throw notFound();
    const row = (await store.findSession(tx, sessionId)) as store.SessionRow;
    if (row.lifecycle === 'draft') throw notFound();
    const host = await authStore.findUser(tx, row.host_id);
    if (!host || host.status !== 'active') throw notFound();
    return row;
  }

  async request(
    userId: string,
    ip: string,
    sessionId: string,
    input: RequestSeatDto,
  ): Promise<SessionDto> {
    if (input.preferredGroupIndex === undefined) {
      const stray: FieldError[] = [];
      if (input.preferredTeamIndex !== undefined)
        stray.push({
          field: 'preferredTeamIndex',
          constraints: ['needsGroup'],
        });
      if (input.preferredRole !== undefined)
        stray.push({ field: 'preferredRole', constraints: ['needsGroup'] });
      if (stray.length > 0)
        throw fail(ErrorCode.VALIDATION_FAILED, HttpStatus.BAD_REQUEST, stray);
    }
    const transaction = await this.sessions.transaction();
    await transaction(async (tx) => {
      const now = this.clock();
      await authStore.lockUser(tx, userId);
      const row = await this.lockVisible(tx, sessionId);
      if (row.host_id === userId) throw conflict('session', 'isHost');
      const own = await participation.lockOwn(tx, sessionId, userId);
      // A retried request returns the existing membership unchanged.
      if (own?.status === 'pending' || own?.status === 'approved') return;
      await this.sessions.throttle(
        tx,
        this.sessions.writeBuckets(userId, ip),
        now,
      );
      this.sessions.ensureOpen(row, now);
      if (row.starts_at.getTime() <= now.getTime())
        throw fail(ErrorCode.JOINING_CLOSED, HttpStatus.CONFLICT);
      this.sessions.ensureVersion(row, input.expectedVersion);
      if (own?.status === 'rejected')
        throw fail(ErrorCode.REQUEST_REJECTED, HttpStatus.CONFLICT);
      if (row.confirmed >= row.capacity)
        throw fail(ErrorCode.TABLE_FULL, HttpStatus.CONFLICT);
      if (
        (await participation.countByStatus(tx, sessionId, 'pending')) >=
        PARTICIPATION_LIMITS.pendingPerSession
      )
        throw fail(ErrorCode.REQUEST_LIMIT_REACHED, HttpStatus.CONFLICT);
      await this.sessions.checkMembershipCap(tx, userId, now);
      const preferences = await this.preferences(tx, sessionId, input);
      await participation.upsertPending(
        tx,
        sessionId,
        userId,
        preferences,
        now,
      );
      await emitSessionEvent(
        tx,
        sessionId,
        [row.host_id],
        'request.received',
        userId,
        now,
      );
    });
    return this.sessions.detailAfterWrite(sessionId, userId);
  }

  /** Preferences must name an existing group/team/role; fullness is ignored. */
  private async preferences(
    tx: Sql,
    sessionId: string,
    input: RequestSeatDto,
  ): Promise<participation.Preferences> {
    if (input.preferredGroupIndex === undefined)
      return { groupIndex: null, teamIndex: null, role: null };
    const groups = await store.listGroups(tx, sessionId);
    const check = checkSlot(groups, [], '', {
      groupIndex: input.preferredGroupIndex,
      teamIndex: input.preferredTeamIndex ?? null,
      role: input.preferredRole?.trim() || null,
    });
    if (!check.ok) {
      const field =
        check.field === 'groupIndex'
          ? 'preferredGroupIndex'
          : check.field === 'teamIndex'
            ? 'preferredTeamIndex'
            : 'preferredRole';
      throw fail(ErrorCode.VALIDATION_FAILED, HttpStatus.BAD_REQUEST, [
        { field, constraints: [check.reason] },
      ]);
    }
    return check.slot;
  }

  /**
   * Immediate own withdrawal (a safety action): allowed until the game ends,
   * including after it started; it never reopens joining by itself.
   */
  async withdraw(
    userId: string,
    ip: string,
    sessionId: string,
  ): Promise<SessionDto> {
    const transaction = await this.sessions.transaction();
    await transaction(async (tx) => {
      const now = this.clock();
      await authStore.lockUser(tx, userId);
      if (!(await store.lockSession(tx, sessionId))) throw notFound();
      const row = (await store.findSession(tx, sessionId)) as store.SessionRow;
      const own = await participation.lockOwn(tx, sessionId, userId);
      if (!own || (row.lifecycle === 'draft' && row.host_id !== userId))
        throw notFound();
      if (own.is_host) throw conflict('session', 'isHost');
      if (own.status !== 'pending' && own.status !== 'approved') return;
      // Cancelled/completed games already hold no seat for anyone.
      if (row.lifecycle !== 'published') return;
      if (row.ends_at.getTime() <= now.getTime())
        throw fail(ErrorCode.SESSION_CLOSED, HttpStatus.CONFLICT);
      await this.sessions.throttle(
        tx,
        [
          [`safety:user:${userId}`, SESSION_THROTTLES.safetyUser],
          [`safety:ip:${this.sessions.ip(ip)}`, SESSION_THROTTLES.safetyIp],
        ],
        now,
      );
      await participation.setStatus(tx, own.id, 'withdrawn', userId, now);
      await emitSessionEvent(
        tx,
        sessionId,
        [row.host_id],
        'request.withdrawn',
        userId,
        now,
      );
    });
    return this.sessions.detailAfterWrite(sessionId, userId);
  }

  async decide(
    userId: string,
    ip: string,
    sessionId: string,
    requestId: string,
    input: DecideRequestDto,
  ): Promise<ParticipationResultDto> {
    if (input.decision === 'reject' && input.assignment)
      throw fail(ErrorCode.VALIDATION_FAILED, HttpStatus.BAD_REQUEST, [
        { field: 'assignment', constraints: ['approveOnly'] },
      ]);
    const transaction = await this.sessions.transaction();
    await transaction(async (tx) => {
      const now = this.clock();
      await authStore.lockUser(tx, userId);
      const row = await this.sessions.lockOwned(tx, userId, sessionId);
      const target = await participation.lockById(tx, sessionId, requestId);
      if (!target || target.is_host) throw notFound();
      const done = input.decision === 'approve' ? 'approved' : 'rejected';
      if (target.status === done) return;
      await this.sessions.throttle(
        tx,
        this.sessions.writeBuckets(userId, ip),
        now,
      );
      this.sessions.ensureOpen(row, now);
      if (row.starts_at.getTime() <= now.getTime())
        throw fail(ErrorCode.JOINING_CLOSED, HttpStatus.CONFLICT);
      this.sessions.ensureVersion(row, input.expectedVersion);
      if (target.status !== 'pending') throw conflict('status', 'notPending');
      if (input.decision === 'reject') {
        await participation.setStatus(tx, target.id, 'rejected', userId, now);
        await emitSessionEvent(
          tx,
          sessionId,
          [target.user_id],
          'request.rejected',
          userId,
          now,
        );
        return;
      }
      const candidate = await authStore.findUser(tx, target.user_id);
      if (!candidate || candidate.status !== 'active')
        throw conflict('status', 'notPending');
      if (row.confirmed >= row.capacity)
        throw fail(ErrorCode.TABLE_FULL, HttpStatus.CONFLICT);
      await participation.setStatus(tx, target.id, 'approved', userId, now);
      await this.place(tx, sessionId, target, input.assignment ?? null);
      await emitSessionEvent(
        tx,
        sessionId,
        [target.user_id],
        'request.approved',
        userId,
        now,
      );
    });
    return this.result(sessionId, requestId, userId);
  }

  /** Explicit slot (must fit) or default placement (preference, then first free). */
  private async place(
    tx: Sql,
    sessionId: string,
    target: participation.ParticipationRow,
    wanted: SlotDto | null,
  ) {
    const groups = await store.listGroups(tx, sessionId);
    const used = await participation.slotUse(tx, sessionId);
    if (wanted) {
      const check = checkSlot(groups, used, target.id, {
        groupIndex: wanted.groupIndex,
        teamIndex: wanted.teamIndex ?? null,
        role: wanted.role?.trim() || null,
      });
      if (!check.ok)
        throw fail(ErrorCode.SLOT_UNAVAILABLE, HttpStatus.CONFLICT, [
          { field: check.field, constraints: [check.reason] },
        ]);
      await participation.assign(
        tx,
        sessionId,
        target.id,
        check.group,
        check.slot,
      );
      return;
    }
    const fit = defaultSlot(groups, used, target.id, {
      groupIndex: target.preferred_group_index ?? undefined,
      teamIndex: target.preferred_team_index,
      role: target.preferred_role,
    });
    if (fit)
      await participation.assign(tx, sessionId, target.id, fit.group, fit.slot);
  }

  async assign(
    userId: string,
    ip: string,
    sessionId: string,
    participationId: string,
    input: AssignmentRequestDto,
  ): Promise<ParticipationResultDto> {
    const transaction = await this.sessions.transaction();
    await transaction(async (tx) => {
      const now = this.clock();
      await authStore.lockUser(tx, userId);
      const row = await this.sessions.lockOwned(tx, userId, sessionId);
      const target = await participation.lockById(
        tx,
        sessionId,
        participationId,
      );
      if (!target) throw notFound();
      await this.sessions.throttle(
        tx,
        this.sessions.writeBuckets(userId, ip),
        now,
      );
      this.sessions.ensureOpen(row, now);
      this.sessions.ensureVersion(row, input.expectedVersion);
      if (target.status !== 'approved') throw conflict('status', 'notApproved');
      await this.place(tx, sessionId, target, input);
    });
    return this.result(sessionId, participationId, userId);
  }

  private async result(
    sessionId: string,
    participationId: string,
    hostId: string,
  ): Promise<ParticipationResultDto> {
    const transaction = await this.sessions.transaction();
    const row = await transaction(async (tx) => {
      const found = await participation.lockById(
        tx,
        sessionId,
        participationId,
      );
      return found as participation.ParticipationRow;
    });
    return {
      participation: this.toParticipant(row, true),
      session: await this.sessions.detailAfterWrite(sessionId, hostId),
    };
  }

  async list(
    userId: string,
    ip: string,
    sessionId: string,
  ): Promise<ParticipantListDto> {
    await this.sessions.admitRead(userId, ip);
    const transaction = await this.sessions.transaction();
    return transaction(async (tx) => {
      const row = await store.findSession(tx, sessionId);
      if (!row) throw notFound();
      if (row.host_id === userId) {
        const rows = await participation.listForSession(tx, sessionId, [
          'pending',
          'approved',
        ]);
        return {
          viewerRole: 'host',
          participants: rows.map((p) => this.toParticipant(p, true)),
        };
      }
      if (row.lifecycle === 'draft') throw notFound();
      const own = await participation.findOwn(tx, sessionId, userId);
      if (own?.status !== 'approved')
        throw fail(ErrorCode.FORBIDDEN, HttpStatus.FORBIDDEN);
      const rows = await participation.listForSession(tx, sessionId, [
        'approved',
      ]);
      return {
        viewerRole: 'participant',
        participants: rows.map((p) => this.toParticipant(p, false)),
      };
    });
  }

  private toParticipant(
    p: participation.ParticipationRow,
    forHost: boolean,
  ): ParticipantDto {
    return {
      id: p.id,
      userId: p.user_id,
      displayName: p.display_name,
      status: p.status,
      isHost: p.is_host,
      requestedAt: p.requested_at.toISOString(),
      preference:
        forHost && p.preferred_group_index !== null
          ? {
              groupIndex: p.preferred_group_index,
              teamIndex: p.preferred_team_index,
              role: p.preferred_role,
            }
          : null,
      assignment: slotView(p),
    };
  }
}
