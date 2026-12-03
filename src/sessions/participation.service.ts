import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { AUTH_CLOCK } from '../auth/auth-clock.js';
import type { OperationDto } from '../commands/operations.dto.js';
import { UserCommandsService } from '../commands/user-commands.service.js';
import { supersede } from '../commands/user-command-execution.js';
import { ErrorCode } from '../common/errors/api-error.js';
import { domainError } from '../commands/domain-error.js';
import { collectEvents } from '../notifications/event-sink.js';
import {
  PUSH_DISPATCHER,
  type PushDispatcher,
} from '../push/push-dispatcher.js';
import * as core from './participation-core.js';
import {
  PARTICIPATION_ACTIONS,
  type DecideCommandInput,
  type RequestCommandInput,
} from './participation-commands.js';
import * as participation from './participation-store.js';
import type {
  AssignmentRequestDto,
  DecideRequestDto,
  ParticipantDto,
  ParticipantListDto,
  ParticipationResultDto,
  RequestSeatDto,
} from './participation.dto.js';
import { lockUser } from './session-rules.js';
import type { SessionDto } from './sessions.dto.js';
import * as store from './sessions-store.js';
import {
  SESSION_THROTTLES,
  SessionsService,
  slotView,
} from './sessions.service.js';

export { PARTICIPATION_LIMITS } from './participation-core.js';

/** Committed result (200) or durable acceptance with the outcome pending (202). */
export type CommandReply<T> =
  | { status: HttpStatus.OK; body: T }
  | { status: HttpStatus.ACCEPTED; body: OperationDto };

/**
 * HTTP layer of seat requests and decisions. Requests and host decisions are
 * durable commands (Idempotency-Key, 202 when the outcome takes longer than
 * ten seconds); withdrawal is an immediate safety transaction; assignments
 * are synchronous host edits. Domain rules live in participation-core.
 */
@Injectable()
export class ParticipationService {
  constructor(
    private readonly sessions: SessionsService,
    private readonly commands: UserCommandsService,
    @Inject(AUTH_CLOCK) private readonly clock: () => Date,
    @Inject(PUSH_DISPATCHER) private readonly push: PushDispatcher,
  ) {}

  /** Ordinary write admission, committed before the command is prepared. */
  private async admitWrite(userId: string, ip: string) {
    const transaction = await this.sessions.transaction();
    await transaction((tx) =>
      this.sessions.throttle(
        tx,
        this.sessions.writeBuckets(userId, ip),
        this.clock(),
      ),
    );
  }

  async request(
    userId: string,
    ip: string,
    sessionId: string,
    idempotencyKey: string | undefined,
    input: RequestSeatDto,
  ): Promise<CommandReply<SessionDto>> {
    const request: core.SeatRequestInput = {
      expectedVersion: input.expectedVersion,
      ...(input.preferredGroupIndex !== undefined && {
        preferredGroupIndex: input.preferredGroupIndex,
      }),
      ...(input.preferredTeamIndex !== undefined && {
        preferredTeamIndex: input.preferredTeamIndex,
      }),
      ...(input.preferredRole !== undefined && {
        preferredRole: input.preferredRole,
      }),
    };
    core.checkSeatRequestShape(request);
    await this.admitWrite(userId, ip);
    const payload: RequestCommandInput = { sessionId, request };
    const submitted = await this.commands.submit({
      actorId: userId,
      idempotencyKey,
      action: PARTICIPATION_ACTIONS.request,
      targetId: sessionId,
      payload,
      workflow: 'participation',
    });
    if (submitted.kind === 'pending')
      return {
        status: HttpStatus.ACCEPTED,
        body: this.commands.toDto(submitted.operation),
      };
    return {
      status: HttpStatus.OK,
      body: await this.sessions.detailAfterWrite(sessionId, userId),
    };
  }

  async decide(
    userId: string,
    ip: string,
    sessionId: string,
    requestId: string,
    idempotencyKey: string | undefined,
    input: DecideRequestDto,
  ): Promise<CommandReply<ParticipationResultDto>> {
    const decision: core.DecisionInput = {
      decision: input.decision,
      expectedVersion: input.expectedVersion,
      ...(input.assignment && {
        assignment: {
          groupIndex: input.assignment.groupIndex,
          teamIndex: input.assignment.teamIndex ?? null,
          role: input.assignment.role ?? null,
        },
      }),
    };
    core.checkDecisionShape(decision);
    await this.admitWrite(userId, ip);
    const payload: DecideCommandInput = { sessionId, requestId, decision };
    const submitted = await this.commands.submit({
      actorId: userId,
      idempotencyKey,
      action: PARTICIPATION_ACTIONS.decide,
      targetId: sessionId,
      payload,
      workflow: 'participation',
    });
    if (submitted.kind === 'pending')
      return {
        status: HttpStatus.ACCEPTED,
        body: this.commands.toDto(submitted.operation),
      };
    return {
      status: HttpStatus.OK,
      body: await this.result(sessionId, requestId, userId),
    };
  }

  /**
   * Immediate own withdrawal (safety bucket). Earlier request commands for
   * this game that have not run yet are superseded first, in the same
   * transaction, so a delayed worker cannot recreate the membership.
   */
  async withdraw(
    userId: string,
    ip: string,
    sessionId: string,
  ): Promise<SessionDto> {
    const transaction = await this.sessions.transaction();
    const pushed = await transaction(async (tx) => {
      const events = collectEvents(tx);
      const now = this.clock();
      await lockUser(tx, userId);
      await this.sessions.throttle(
        tx,
        [
          [`safety:user:${userId}`, SESSION_THROTTLES.safetyUser],
          [`safety:ip:${this.sessions.ip(ip)}`, SESSION_THROTTLES.safetyIp],
        ],
        now,
      );
      const queued = await core.supersedeRequests(tx, userId, sessionId);
      await supersede(tx, queued, now);
      await core.withdrawSeat(tx, userId, sessionId, now, queued.length > 0);
      return { eventIds: [...events], operationIds: queued };
    });
    await this.push.dispatch(pushed);
    return this.sessions.detailAfterWrite(sessionId, userId);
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
      await lockUser(tx, userId);
      await this.sessions.throttle(
        tx,
        this.sessions.writeBuckets(userId, ip),
        now,
      );
      await core.assignSlot(
        tx,
        userId,
        sessionId,
        participationId,
        {
          expectedVersion: input.expectedVersion,
          groupIndex: input.groupIndex,
          teamIndex: input.teamIndex ?? null,
          role: input.role ?? null,
        },
        now,
      );
    });
    return this.result(sessionId, participationId, userId);
  }

  private async result(
    sessionId: string,
    participationId: string,
    hostId: string,
  ): Promise<ParticipationResultDto> {
    const transaction = await this.sessions.transaction();
    const row = await transaction((tx) =>
      participation.lockById(tx, sessionId, participationId),
    );
    return {
      participation: this.toParticipant(
        row as participation.ParticipationRow,
        true,
      ),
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
      if (!row) throw domainError(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND);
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
      if (row.lifecycle === 'draft')
        throw domainError(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND);
      const own = await participation.findOwn(tx, sessionId, userId);
      if (own?.status !== 'approved')
        throw domainError(ErrorCode.FORBIDDEN, HttpStatus.FORBIDDEN);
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
