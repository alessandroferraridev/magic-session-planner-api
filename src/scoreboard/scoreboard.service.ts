import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { keyedHash } from '../auth/auth-crypto.js';
import { AUTH_CLOCK } from '../auth/auth-clock.js';
import { AuthKeysService } from '../auth/auth-keys.service.js';
import { rateLimited } from '../auth/auth-proofs.service.js';
import { checkDisplayName } from '../auth/profile-rules.js';
import { hit, type ThrottleRule } from '../auth/throttle.js';
import type { Sql } from '../commands/command-store.js';
import {
  admitNewKey,
  canonicalJson,
  uuidV7Timestamp,
} from '../commands/idempotency.js';
import { typeormTransactionRunner } from '../commands/typeorm-transaction.js';
import {
  ApiException,
  ErrorCode,
  type FieldError,
} from '../common/errors/api-error.js';
import { DatabaseConnection } from '../database/database-connection.js';
import { FORMAT_CATALOGUE } from '../formats/catalogue/catalogue.js';
import { blockRelation } from '../sessions/blocks-core.js';
import { userStatus } from '../sessions/session-rules.js';
import * as sessions from '../sessions/sessions-store.js';
import { SESSION_THROTTLES } from '../sessions/sessions.service.js';
import * as rules from './scoreboard-rules.js';
import { SCOREBOARD_LIMITS } from './scoreboard-rules.js';
import * as store from './scoreboard-store.js';
import type {
  AdjustGameRequestDto,
  CreateGameRequestDto,
  GameDto,
  GameMemberDto,
  GuestRequestDto,
  ScoreboardDto,
  SessionGuestDto,
  UpdateGameRequestDto,
} from './scoreboard.dto.js';

export const SCOREBOARD_THROTTLES = {
  adjustUser: { limit: 120, windowMs: 60_000 },
} as const satisfies Record<string, ThrottleRule>;

const KEY_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fail = (code: ErrorCode, status: HttpStatus, message: string) =>
  new ApiException(code, status, message);
const notFound = () =>
  fail(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, 'Resource not found');
const invalid = (fieldErrors: FieldError[]) =>
  new ApiException(
    ErrorCode.VALIDATION_FAILED,
    HttpStatus.BAD_REQUEST,
    'Request validation failed',
    fieldErrors,
  );
const closed = () =>
  fail(
    ErrorCode.SCOREBOARD_CLOSED,
    HttpStatus.CONFLICT,
    'The games of this session can no longer be changed',
  );
const stale = () =>
  fail(
    ErrorCode.CONFLICT,
    HttpStatus.CONFLICT,
    'The game changed; reload it and try again',
  );

/** Session games, their scoreboards and guests (docs scoreboard.md). */
@Injectable()
export class ScoreboardService {
  constructor(
    private readonly database: DatabaseConnection,
    private readonly keys: AuthKeysService,
    @Inject(AUTH_CLOCK) private readonly clock: () => Date,
  ) {}

  private async run<T>(fn: (tx: Sql, now: Date) => Promise<T>): Promise<T> {
    const transaction = typeormTransactionRunner(
      await this.database.ensureInitialized(),
    );
    return transaction((tx) => fn(tx, this.clock()));
  }

  private ip(ip: string) {
    return keyedHash(this.keys.hashKey, `ip:${ip}`);
  }

  private async throttle(
    tx: Sql,
    buckets: [string, ThrottleRule][],
    now: Date,
  ) {
    for (const [bucket, rule] of buckets) {
      const result = await hit(tx, bucket, rule, now);
      if (!result.allowed) throw rateLimited(result.retryAfterSeconds);
    }
  }

  private writeLimit(tx: Sql, userId: string, ip: string, now: Date) {
    return this.throttle(
      tx,
      [
        [`write:user:${userId}`, SESSION_THROTTLES.writeUser],
        [`write:ip:${this.ip(ip)}`, SESSION_THROTTLES.writeIp],
      ],
      now,
    );
  }

  private async admitRead(userId: string, ip: string) {
    await this.run((tx, now) =>
      this.throttle(
        tx,
        [
          [`read:user:${userId}`, SESSION_THROTTLES.readUser],
          [`read:ip:${this.ip(ip)}`, SESSION_THROTTLES.readIp],
        ],
        now,
      ),
    );
  }

  /**
   * The session for its host or an approved participant whose host is
   * reachable (active, no block either way); everyone else gets 404.
   */
  private async access(
    tx: Sql,
    sessionId: string,
    userId: string,
  ): Promise<sessions.SessionRow> {
    const row = await sessions.findSession(tx, sessionId);
    if (!row) throw notFound();
    if (row.host_id === userId) return row;
    const own = await sessions.findParticipation(tx, sessionId, userId);
    if (own?.status !== 'approved') throw notFound();
    if (
      (await userStatus(tx, row.host_id)) !== 'active' ||
      (await blockRelation(tx, row.host_id, userId))
    )
      throw notFound();
    return row;
  }

  /** Access plus the change window, under the session lock. */
  private async lockForChange(
    tx: Sql,
    sessionId: string,
    userId: string,
    now: Date,
  ) {
    if (!(await sessions.lockSession(tx, sessionId))) throw notFound();
    const row = await this.access(tx, sessionId, userId);
    if (!rules.canChange(row, now)) throw closed();
    return row;
  }

  // ------------------------------------------------------------- reads

  async scoreboard(
    userId: string,
    ip: string,
    sessionId: string,
  ): Promise<ScoreboardDto> {
    await this.admitRead(userId, ip);
    return this.run(async (tx, now) => {
      const row = await this.access(tx, sessionId, userId);
      const records = await store.loadGames(tx, sessionId);
      const games = toGames(records);
      return {
        canChange: rules.canChange(row, now),
        defaults: rules.gameDefaults(FORMAT_CATALOGUE, row.format_selection),
        players: (await store.listPlayers(tx, sessionId)).map((p) => ({
          userId: p.user_id,
          displayName: p.display_name,
          isHost: p.is_host,
        })),
        guests: (await store.listGuests(tx, sessionId)).map(toGuest),
        games,
        summary: rules.summarize(
          games.map((g) => ({
            status: g.status,
            sides: g.sides.map((s) => ({
              placement: s.placement,
              members: s.members,
            })),
          })),
        ),
      };
    });
  }

  async game(
    userId: string,
    ip: string,
    sessionId: string,
    gameId: string,
  ): Promise<GameDto> {
    await this.admitRead(userId, ip);
    return this.run(async (tx) => {
      await this.access(tx, sessionId, userId);
      return this.loadGame(tx, sessionId, gameId);
    });
  }

  private async loadGame(tx: Sql, sessionId: string, gameId: string) {
    const game = toGames(await store.loadGames(tx, sessionId, gameId))[0];
    if (!game) throw notFound();
    return game;
  }

  // ------------------------------------------------------------- games

  async createGame(
    userId: string,
    ip: string,
    sessionId: string,
    idempotencyKey: string | undefined,
    input: CreateGameRequestDto,
  ): Promise<GameDto> {
    if (!idempotencyKey || !KEY_SHAPE.test(idempotencyKey))
      throw fail(
        ErrorCode.INVALID_IDEMPOTENCY_KEY,
        HttpStatus.BAD_REQUEST,
        'Idempotency-Key must be a current UUIDv7',
      );
    const key = idempotencyKey.toLowerCase();
    const sides = input.sides.map((side, index) => ({
      label: sideLabel(side.label, index),
      members: side.members.map((m, position) => {
        if (Boolean(m.userId) === Boolean(m.guestId))
          throw invalid([
            {
              field: `sides.${index}.members.${position}`,
              constraints: ['exactlyOne'],
            },
          ]);
        return {
          userId: m.userId?.toLowerCase() ?? null,
          guestId: m.guestId?.toLowerCase() ?? null,
        };
      }),
    }));
    const people = sides.flatMap((s) => s.members);
    if (people.length > SCOREBOARD_LIMITS.membersPerGame)
      throw invalid([{ field: 'sides', constraints: ['maxMembers'] }]);
    const ids = people.map((p) => p.userId ?? `g:${p.guestId}`);
    if (new Set(ids).size !== ids.length)
      throw fail(
        ErrorCode.DUPLICATE_MEMBER,
        HttpStatus.CONFLICT,
        'A person can be on only one side of a game',
      );
    const digest = keyedHash(
      this.keys.hashKey,
      `game.create\n${sessionId}\n${canonicalJson({ sides, startingLife: input.startingLife, commanderDamage: input.commanderDamage })}`,
    );

    const gameId = await this.run(async (tx, now) => {
      const row = await this.lockForChange(tx, sessionId, userId, now);
      const existing = await store.findGameByKey(tx, sessionId, key);
      if (existing) {
        if (existing.creation_digest !== digest)
          throw fail(
            ErrorCode.IDEMPOTENCY_CONFLICT,
            HttpStatus.CONFLICT,
            'This idempotency key was used for a different request',
          );
        return existing.id;
      }
      const admission = admitNewKey(key, now);
      if (admission === 'expired')
        throw fail(
          ErrorCode.IDEMPOTENCY_KEY_EXPIRED,
          HttpStatus.CONFLICT,
          'This idempotency key is too old; start a new request',
        );
      if (admission === 'invalid')
        throw fail(
          ErrorCode.INVALID_IDEMPOTENCY_KEY,
          HttpStatus.BAD_REQUEST,
          'Idempotency-Key must be a current UUIDv7',
        );
      await this.writeLimit(tx, userId, ip, now);
      const count = await store.countGames(tx, sessionId);
      if (count.n >= SCOREBOARD_LIMITS.gamesPerSession)
        throw fail(
          ErrorCode.GAME_LIMIT_REACHED,
          HttpStatus.CONFLICT,
          'This session has the maximum number of games',
        );
      const players = new Map(
        (await store.listPlayers(tx, sessionId)).map((p) => [
          p.user_id,
          p.display_name,
        ]),
      );
      const guests = await store.sessionGuestIds(tx, sessionId);
      for (const p of people)
        if (
          p.userId ? !players.has(p.userId) : !guests.has(p.guestId as string)
        )
          throw fail(
            ErrorCode.MEMBER_NOT_ELIGIBLE,
            HttpStatus.UNPROCESSABLE_ENTITY,
            'Only the host, approved players and guests of the session can play',
          );
      const defaults = rules.gameDefaults(
        FORMAT_CATALOGUE,
        row.format_selection,
      );
      const startingLife = input.startingLife ?? defaults.startingLife;
      const id = await store.insertGame(tx, {
        sessionId,
        number: count.last + 1,
        startingLife,
        commanderDamage: input.commanderDamage ?? defaults.commanderDamage,
        userId,
        key,
        digest,
        now,
      });
      for (const [position, side] of sides.entries()) {
        const sideId = await store.insertSide(
          tx,
          id,
          position,
          side.label,
          startingLife,
        );
        for (const [index, member] of side.members.entries())
          await store.insertMember(tx, {
            gameId: id,
            sideId,
            position: index,
            userId: member.userId,
            guestId: member.guestId,
            displayName: member.userId
              ? (players.get(member.userId) ?? null)
              : null,
          });
      }
      return id;
    });
    return this.run((tx) => this.loadGame(tx, sessionId, gameId));
  }

  async adjust(
    userId: string,
    sessionId: string,
    gameId: string,
    input: AdjustGameRequestDto,
  ): Promise<GameDto> {
    const operationId = input.operationId.toLowerCase();
    if (uuidV7Timestamp(operationId) === null)
      throw invalid([{ field: 'operationId', constraints: ['uuidV7'] }]);
    return this.run(async (tx, now) => {
      await this.throttle(
        tx,
        [[`scoreboard-adjust:user:${userId}`, SCOREBOARD_THROTTLES.adjustUser]],
        now,
      );
      const row = await this.access(tx, sessionId, userId);
      const game = await store.lockGame(tx, sessionId, gameId);
      if (!game) throw notFound();
      const replay = !(await store.recordAdjustment(
        tx,
        gameId,
        operationId,
        userId,
        now,
      ));
      if (replay) return this.loadGame(tx, sessionId, gameId);
      if (!rules.canChange(row, now)) throw closed();
      if (game.status !== 'in_progress')
        throw fail(
          ErrorCode.GAME_FINISHED,
          HttpStatus.CONFLICT,
          'This game is over; reopen it to change the counters',
        );
      if (admitNewKey(operationId, now) !== 'ok')
        throw fail(
          ErrorCode.IDEMPOTENCY_KEY_EXPIRED,
          HttpStatus.CONFLICT,
          'This operation is too old; reload the game',
        );
      const records = await store.loadGames(tx, sessionId, gameId);
      const sides = new Map(records.sides.map((s) => [s.id, { ...s }]));
      const members = new Map(records.members.map((m) => [m.id, m]));
      const damage = new Map(
        records.damage.map((d) => [
          `${d.source_member_id}:${d.target_side_id}`,
          { ...d },
        ]),
      );
      const touchedDamage = new Set<string>();
      for (const [index, change] of input.changes.entries()) {
        const side = sides.get(change.sideId.toLowerCase());
        if (!side)
          throw invalid([
            { field: `changes.${index}.sideId`, constraints: ['notFound'] },
          ]);
        if (change.kind === 'life')
          side.life = rules.clamp(
            side.life + change.delta,
            rules.LIFE_RANGE.min,
            rules.LIFE_RANGE.max,
          );
        else if (change.kind === 'poison')
          side.poison = rules.clamp(
            side.poison + change.delta,
            rules.COUNTER_RANGE.min,
            rules.COUNTER_RANGE.max,
          );
        else {
          const source = members.get(
            change.sourceMemberId?.toLowerCase() ?? '',
          );
          if (!game.commander_damage || !source || source.side_id === side.id)
            throw invalid([
              {
                field: `changes.${index}.sourceMemberId`,
                constraints: ['commanderSource'],
              },
            ]);
          const key = `${source.id}:${side.id}`;
          const entry = damage.get(key) ?? {
            game_id: gameId,
            source_member_id: source.id,
            target_side_id: side.id,
            amount: 0,
          };
          entry.amount = rules.clamp(
            entry.amount + change.delta,
            rules.COUNTER_RANGE.min,
            rules.COUNTER_RANGE.max,
          );
          damage.set(key, entry);
          touchedDamage.add(key);
        }
      }
      for (const side of sides.values())
        await store.writeSideCounters(tx, side.id, side.life, side.poison);
      for (const key of touchedDamage)
        await store.writeDamage(tx, damage.get(key) as store.DamageRow);
      await store.updateGame(tx, gameId, { adjusted: true }, now);
      return this.loadGame(tx, sessionId, gameId);
    });
  }

  async updateGame(
    userId: string,
    ip: string,
    sessionId: string,
    gameId: string,
    input: UpdateGameRequestDto,
  ): Promise<GameDto> {
    return this.run(async (tx, now) => {
      const row = await this.access(tx, sessionId, userId);
      const game = await store.lockGame(tx, sessionId, gameId);
      if (!game) throw notFound();
      if (!rules.canChange(row, now)) throw closed();
      if (game.version !== input.expectedVersion) throw stale();
      await this.writeLimit(tx, userId, ip, now);
      const sideIds = (await store.loadGames(tx, sessionId, gameId)).sides.map(
        (s) => s.id,
      );
      switch (input.action) {
        case 'finish': {
          if (game.status === 'void') throw stale();
          const placements = input.winnerSideId
            ? sideIds.includes(input.winnerSideId.toLowerCase())
              ? rules.winnerPlacements(
                  sideIds,
                  input.winnerSideId.toLowerCase(),
                )
              : null
            : (input.placements ?? []).map((p) => ({
                sideId: p.sideId.toLowerCase(),
                placement: p.placement,
              }));
          const issue = placements
            ? rules.checkPlacements(sideIds, placements)
            : 'sides';
          if (issue)
            throw invalid([
              {
                field: input.winnerSideId ? 'winnerSideId' : 'placements',
                constraints: [issue],
              },
            ]);
          await store.writePlacements(tx, gameId, placements);
          await store.updateGame(
            tx,
            gameId,
            { status: 'finished', finishedAt: now },
            now,
          );
          break;
        }
        case 'draw':
          if (game.status === 'void') throw stale();
          await store.writePlacements(
            tx,
            gameId,
            sideIds.map((sideId) => ({ sideId, placement: 1 })),
          );
          await store.updateGame(
            tx,
            gameId,
            { status: 'finished', finishedAt: now },
            now,
          );
          break;
        case 'reopen':
          if (game.status === 'in_progress') throw stale();
          await store.writePlacements(tx, gameId, null);
          await store.updateGame(
            tx,
            gameId,
            { status: 'in_progress', finishedAt: null },
            now,
          );
          break;
        case 'void':
          if (game.status === 'void') throw stale();
          await store.writePlacements(tx, gameId, null);
          await store.updateGame(
            tx,
            gameId,
            { status: 'void', finishedAt: now },
            now,
          );
          break;
        case 'startingLife':
          if (input.startingLife === undefined)
            throw invalid([
              { field: 'startingLife', constraints: ['required'] },
            ]);
          if (game.status !== 'in_progress' || game.adjusted)
            throw fail(
              ErrorCode.GAME_FINISHED,
              HttpStatus.CONFLICT,
              'Starting life can change only before any counter changes',
            );
          await store.resetLife(tx, gameId, input.startingLife);
          await store.updateGame(
            tx,
            gameId,
            { startingLife: input.startingLife },
            now,
          );
          break;
      }
      return this.loadGame(tx, sessionId, gameId);
    });
  }

  // ------------------------------------------------------------ guests

  async addGuest(
    userId: string,
    ip: string,
    sessionId: string,
    input: GuestRequestDto,
  ): Promise<SessionGuestDto> {
    const name = guestName(input.displayName);
    return this.run(async (tx, now) => {
      await this.lockForChange(tx, sessionId, userId, now);
      await this.writeLimit(tx, userId, ip, now);
      if (
        (await store.countGuests(tx, sessionId)) >=
        SCOREBOARD_LIMITS.guestsPerSession
      )
        throw fail(
          ErrorCode.GUEST_LIMIT_REACHED,
          HttpStatus.CONFLICT,
          'This session has the maximum number of guests',
        );
      const id = await store.insertGuest(tx, sessionId, name, userId, now);
      return { id, displayName: name, inUse: false };
    });
  }

  async renameGuest(
    userId: string,
    ip: string,
    sessionId: string,
    guestId: string,
    input: GuestRequestDto,
  ): Promise<SessionGuestDto> {
    const name = guestName(input.displayName);
    return this.run(async (tx, now) => {
      await this.lockForChange(tx, sessionId, userId, now);
      if (!(await store.lockGuest(tx, sessionId, guestId))) throw notFound();
      await this.writeLimit(tx, userId, ip, now);
      await store.renameGuest(tx, guestId, name, now);
      return {
        id: guestId,
        displayName: name,
        inUse: await store.guestInUse(tx, guestId),
      };
    });
  }

  async deleteGuest(
    userId: string,
    ip: string,
    sessionId: string,
    guestId: string,
  ): Promise<void> {
    await this.run(async (tx, now) => {
      await this.lockForChange(tx, sessionId, userId, now);
      if (!(await store.lockGuest(tx, sessionId, guestId))) throw notFound();
      await this.writeLimit(tx, userId, ip, now);
      if (await store.guestInUse(tx, guestId))
        throw fail(
          ErrorCode.GUEST_IN_USE,
          HttpStatus.CONFLICT,
          'This guest played a game; rename it instead',
        );
      await store.deleteGuest(tx, guestId);
    });
  }
}

function guestName(input: string): string {
  const check = checkDisplayName(input);
  if (check.ok) return check.value;
  if (check.reason === 'blocked')
    throw new ApiException(
      ErrorCode.CONTENT_NOT_ALLOWED,
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Content is not allowed',
      [{ field: 'displayName', constraints: ['contentNotAllowed'] }],
    );
  throw invalid([{ field: 'displayName', constraints: [check.reason] }]);
}

function sideLabel(input: string | undefined, index: number): string | null {
  if (input === undefined || input.trim() === '') return null;
  const check = checkDisplayName(input);
  if (check.ok) return check.value;
  if (check.reason === 'blocked')
    throw new ApiException(
      ErrorCode.CONTENT_NOT_ALLOWED,
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Content is not allowed',
      [{ field: `sides.${index}.label`, constraints: ['contentNotAllowed'] }],
    );
  throw invalid([
    {
      field: `sides.${index}.label`,
      constraints: [check.reason],
    },
  ]);
}

function toGuest(row: store.GuestRow): SessionGuestDto {
  return { id: row.id, displayName: row.display_name, inUse: row.in_use };
}

function toMember(row: store.MemberRow): GameMemberDto {
  return {
    id: row.id,
    kind: row.guest_id ? 'guest' : row.user_id ? 'user' : 'deleted',
    userId: row.user_id,
    guestId: row.guest_id,
    displayName: row.guest_id || row.user_id ? row.display_name : null,
  };
}

function toGames(records: store.GameRecords): GameDto[] {
  return records.games.map((game) => ({
    id: game.id,
    number: game.number,
    status: game.status,
    startingLife: game.starting_life,
    commanderDamage: game.commander_damage,
    adjusted: game.adjusted,
    version: game.version,
    startedAt: game.started_at.toISOString(),
    finishedAt: game.finished_at?.toISOString() ?? null,
    sides: records.sides
      .filter((side) => side.game_id === game.id)
      .map((side) => ({
        id: side.id,
        position: side.position,
        label: side.label,
        life: side.life,
        poison: side.poison,
        placement: side.placement,
        members: records.members
          .filter((m) => m.side_id === side.id)
          .map(toMember),
        commanderDamage: records.damage
          .filter((d) => d.target_side_id === side.id)
          .map((d) => ({
            sourceMemberId: d.source_member_id,
            amount: d.amount,
          })),
      })),
  }));
}
