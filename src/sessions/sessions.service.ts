import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { blockRelation } from './blocks-core.js';
import {
  COMPLETION_SCHEDULER,
  type CompletionScheduler,
} from './completion-scheduler.js';
import type { CompletionTarget } from './session-completion.js';
import { collectEvents } from '../notifications/event-sink.js';
import {
  PUSH_DISPATCHER,
  type PushDispatcher,
} from '../push/push-dispatcher.js';
import { keyedHash } from '../auth/auth-crypto.js';
import { AUTH_CLOCK } from '../auth/auth-clock.js';
import { AuthKeysService } from '../auth/auth-keys.service.js';
import { rateLimited } from '../auth/auth-proofs.service.js';
import * as authStore from '../auth/auth-store.js';
import { hit, type ThrottleRule } from '../auth/throttle.js';
import type { Sql } from '../commands/command-store.js';
import { admitNewKey, canonicalJson } from '../commands/idempotency.js';
import { typeormTransactionRunner } from '../commands/typeorm-transaction.js';
import {
  ApiException,
  ErrorCode,
  type FieldError,
} from '../common/errors/api-error.js';
import { publicTextIssue } from '../common/validation/public-text-filter.js';
import { checkText } from '../common/validation/text-rules.js';
import { DatabaseConnection } from '../database/database-connection.js';
import { FORMAT_CATALOGUE } from '../formats/catalogue/catalogue.js';
import {
  validateFormatSelection,
  type SelectionResult,
} from '../formats/selection/format-selection.js';
import * as places from '../places/places-store.js';
import * as participation from './participation-store.js';
import { emitSessionEvent, memberIds } from './session-events.js';
import * as rules from './session-rules.js';
import { SESSION_LIMITS } from './session-rules.js';
import * as store from './sessions-store.js';
import type {
  CreateSessionRequestDto,
  MySessionsQueryDto,
  SessionCardDto,
  SessionDto,
  SessionListDto,
  SessionLocationDto,
  UpdateSessionRequestDto,
} from './sessions.dto.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export { SESSION_LIMITS };

export const SESSION_THROTTLES = {
  createUser: { limit: 5, windowMs: HOUR },
  createIp: { limit: 20, windowMs: HOUR },
  writeUser: { limit: 30, windowMs: 60_000 },
  writeIp: { limit: 60, windowMs: 60_000 },
  editsPerSession: { limit: 20, windowMs: DAY },
  safetyUser: { limit: 10, windowMs: 60_000 },
  safetyIp: { limit: 30, windowMs: 60_000 },
  readUser: { limit: 60, windowMs: 60_000 },
  readIp: { limit: 120, windowMs: 60_000 },
} as const satisfies Record<string, ThrottleRule>;

const KEY_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LANGUAGE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/;

type ValidFormat = Extract<SelectionResult, { ok: true }>;
export type Viewer = SessionCardDto['viewerRole'];

const MESSAGES = {
  [ErrorCode.VALIDATION_FAILED]: 'Request validation failed',
  [ErrorCode.NOT_FOUND]: 'Resource not found',
  [ErrorCode.FORBIDDEN]: 'This operation is not allowed',
  [ErrorCode.CONTENT_NOT_ALLOWED]: 'Content is not allowed',
  [ErrorCode.CONFLICT]: 'The session changed; reload it and try again',
} as const;

const err = (
  code: keyof typeof MESSAGES,
  status: HttpStatus,
  fieldErrors?: FieldError[],
) => new ApiException(code, status, MESSAGES[code], fieldErrors);

const notFound = () => err(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND);
const invalid = (errors: FieldError[]) =>
  err(ErrorCode.VALIDATION_FAILED, HttpStatus.BAD_REQUEST, errors);

/** Maps format validation outcomes to the documented HTTP contract. */
function requireFormat(result: SelectionResult): ValidFormat {
  if (result.ok) return result;
  switch (result.kind) {
    case 'schema':
      throw new ApiException(
        ErrorCode.UNSUPPORTED_FORMAT_SCHEMA,
        HttpStatus.UNPROCESSABLE_ENTITY,
        'This format setup is not supported; update the app',
        result.errors,
      );
    case 'revision':
      throw new ApiException(
        ErrorCode.FORMAT_PROFILE_CHANGED,
        HttpStatus.CONFLICT,
        'The format revision changed; pick the format again',
        result.errors,
      );
    case 'content':
      throw err(
        ErrorCode.CONTENT_NOT_ALLOWED,
        HttpStatus.UNPROCESSABLE_ENTITY,
        result.errors,
      );
    default:
      throw invalid(result.errors);
  }
}

interface TextValues {
  title?: string;
  description?: string | null;
  playLanguage?: string;
  playStyleNotes?: string | null;
  accessibilityNotes?: string | null;
  startsAt?: Date;
  endsAt?: Date;
}

/** Shape and content checks shared by create and edit (no database). */
function checkFields(input: Partial<CreateSessionRequestDto>): TextValues {
  const errors: FieldError[] = [];
  const content: FieldError[] = [];
  const out: TextValues = {};
  const text = (
    name: 'title' | 'description' | 'playStyleNotes' | 'accessibilityNotes',
    min: number,
    max: number,
    multiline: boolean,
  ) => {
    const value = input[name];
    if (value === undefined) return;
    if (value === null || (name !== 'title' && value.trim() === '')) {
      if (name === 'title')
        errors.push({ field: name, constraints: ['length'] });
      else out[name] = null;
      return;
    }
    const check = checkText(value, min, max, { multiline });
    if (!check.ok) {
      errors.push({ field: name, constraints: [check.reason] });
      return;
    }
    if (publicTextIssue(check.value))
      content.push({ field: name, constraints: ['contentNotAllowed'] });
    out[name] = check.value;
  };
  text('title', 3, 80, false);
  text('description', 1, 2000, true);
  text('playStyleNotes', 1, 500, true);
  text('accessibilityNotes', 1, 500, true);
  if (input.playLanguage !== undefined) {
    const tag = input.playLanguage.trim();
    let canonical: string | undefined;
    try {
      canonical = LANGUAGE.test(tag)
        ? Intl.getCanonicalLocales(tag)[0]
        : undefined;
    } catch {
      canonical = undefined;
    }
    if (!canonical || canonical.length > 35)
      errors.push({ field: 'playLanguage', constraints: ['languageTag'] });
    else out.playLanguage = canonical;
  }
  for (const name of ['startsAt', 'endsAt'] as const) {
    const value = input[name];
    if (value !== undefined) out[name] = new Date(value);
  }
  if (errors.length > 0) throw invalid(errors);
  if (content.length > 0)
    throw err(
      ErrorCode.CONTENT_NOT_ALLOWED,
      HttpStatus.UNPROCESSABLE_ENTITY,
      content,
    );
  return out;
}

/** Publication/schedule rules: positive ≤ 24 h, start ≤ 90 days, end ahead. */
function checkSchedule(startsAt: Date, endsAt: Date, now: Date) {
  const errors: FieldError[] = [];
  const duration = endsAt.getTime() - startsAt.getTime();
  if (duration <= 0)
    errors.push({ field: 'endsAt', constraints: ['afterStart'] });
  else if (duration > SESSION_LIMITS.maxDurationMs)
    errors.push({ field: 'endsAt', constraints: ['maxDuration'] });
  if (startsAt.getTime() - now.getTime() > SESSION_LIMITS.startHorizonMs)
    errors.push({ field: 'startsAt', constraints: ['horizon'] });
  if (endsAt.getTime() <= now.getTime())
    errors.push({ field: 'endsAt', constraints: ['past'] });
  if (errors.length > 0) throw invalid(errors);
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** Current assignment of a membership, if any. */
export const slotView = (p: {
  group_index: number | null;
  team_index: number | null;
  role: string | null;
}) =>
  p.group_index === null
    ? null
    : { groupIndex: p.group_index, teamIndex: p.team_index, role: p.role };

/** City-level card shared by lists and discovery: never venue or address. */
export function sessionCard(
  row: store.SessionRow,
  viewer: Viewer,
): SessionCardDto {
  const selection = row.format_selection;
  const commander = selection.settings.commander as
    { targetBracket?: number } | undefined;
  return {
    id: row.id,
    title: row.title,
    lifecycle: row.lifecycle,
    startsAt: row.starts_at.toISOString(),
    endsAt: row.ends_at.toISOString(),
    timezone: row.timezone,
    city:
      row.city_id && row.city_name && row.country_code
        ? {
            id: row.city_id,
            name: row.city_name,
            countryCode: row.country_code,
          }
        : null,
    capacity: row.capacity,
    confirmedPlayers: row.confirmed,
    availableSeats: Math.max(0, row.capacity - row.confirmed),
    hostParticipates: row.host_participates,
    format: {
      formatCode: selection.formatCode,
      profileCode: selection.profileCode,
      formatRevision: selection.formatRevision,
      baseCode: row.base_code,
      modifierCodes: row.modifier_codes,
      families: row.families,
      medium: selection.medium,
      playIntent: selection.playIntent,
      customLabel: row.custom_label,
      targetBracket: commander?.targetBracket ?? null,
    },
    viewerRole: viewer,
  };
}

/** Hosted sessions: drafts, publication, edits, cancellation and reads. */
@Injectable()
export class SessionsService {
  constructor(
    private readonly database: DatabaseConnection,
    private readonly keys: AuthKeysService,
    @Inject(AUTH_CLOCK) private readonly clock: () => Date,
    @Inject(PUSH_DISPATCHER) private readonly push: PushDispatcher,
    @Inject(COMPLETION_SCHEDULER)
    private readonly completion: CompletionScheduler,
  ) {}

  async transaction() {
    return typeormTransactionRunner(await this.database.ensureInitialized());
  }

  async throttle(tx: Sql, buckets: [string, ThrottleRule][], now: Date) {
    for (const [bucket, rule] of buckets) {
      const result = await hit(tx, bucket, rule, now);
      if (!result.allowed) throw rateLimited(result.retryAfterSeconds);
    }
  }

  ip(ip: string) {
    return keyedHash(this.keys.hashKey, `ip:${ip}`);
  }

  writeBuckets(userId: string, ip: string): [string, ThrottleRule][] {
    return [
      [`write:user:${userId}`, SESSION_THROTTLES.writeUser],
      [`write:ip:${this.ip(ip)}`, SESSION_THROTTLES.writeIp],
    ];
  }

  /** Protected ordinary reads: committed before the read itself. */
  async admitRead(userId: string, ip: string) {
    const transaction = await this.transaction();
    await transaction((tx) =>
      this.throttle(
        tx,
        [
          [`read:user:${userId}`, SESSION_THROTTLES.readUser],
          [`read:ip:${this.ip(ip)}`, SESSION_THROTTLES.readIp],
        ],
        this.clock(),
      ),
    );
  }

  async create(
    userId: string,
    ip: string,
    idempotencyKey: string | undefined,
    input: CreateSessionRequestDto,
  ): Promise<SessionDto> {
    if (!idempotencyKey || !KEY_SHAPE.test(idempotencyKey))
      throw new ApiException(
        ErrorCode.INVALID_IDEMPOTENCY_KEY,
        HttpStatus.BAD_REQUEST,
        'Idempotency-Key must be a current UUIDv7',
      );
    const key = idempotencyKey.toLowerCase();
    const fields = checkFields(input);
    const format = requireFormat(
      validateFormatSelection(
        FORMAT_CATALOGUE,
        input.formatSelection,
        input.capacity,
      ),
    );
    const hostParticipates = input.hostParticipates ?? true;
    const digest = keyedHash(
      this.keys.hashKey,
      `session.create\n${canonicalJson(Object.assign({}, input, { hostParticipates }))}`,
    );

    const transaction = await this.transaction();
    const id = await transaction(async (tx) => {
      const now = this.clock();
      await authStore.lockUser(tx, userId);
      const existing = await store.findByCreationKey(tx, userId, key);
      if (existing) {
        if (existing.creation_digest !== digest)
          throw new ApiException(
            ErrorCode.IDEMPOTENCY_CONFLICT,
            HttpStatus.CONFLICT,
            'This idempotency key was used for a different request',
          );
        return existing.id;
      }
      const admission = admitNewKey(key, now);
      if (admission === 'expired')
        throw new ApiException(
          ErrorCode.IDEMPOTENCY_KEY_EXPIRED,
          HttpStatus.CONFLICT,
          'This idempotency key is too old; start a new request',
        );
      if (admission === 'invalid')
        throw new ApiException(
          ErrorCode.INVALID_IDEMPOTENCY_KEY,
          HttpStatus.BAD_REQUEST,
          'Idempotency-Key must be a current UUIDv7',
        );
      checkSchedule(fields.startsAt as Date, fields.endsAt as Date, now);
      await this.throttle(
        tx,
        [
          [`session-create:user:${userId}`, SESSION_THROTTLES.createUser],
          [`session-create:ip:${this.ip(ip)}`, SESSION_THROTTLES.createIp],
        ],
        now,
      );
      const venue = await places.findOwnedVenue(tx, userId, input.venueId);
      if (!venue)
        throw invalid([{ field: 'venueId', constraints: ['notFound'] }]);
      if (
        (await store.countHosted(tx, userId, 'draft', now)) >=
        SESSION_LIMITS.drafts
      )
        throw new ApiException(
          ErrorCode.DRAFT_LIMIT_REACHED,
          HttpStatus.CONFLICT,
          'You have reached the maximum number of drafts',
        );
      if (hostParticipates) await this.checkMembershipCap(tx, userId, now);
      const sessionId = await store.insertSession(tx, {
        hostId: userId,
        venue,
        values: {
          title: fields.title as string,
          description: fields.description ?? null,
          playLanguage: fields.playLanguage as string,
          playStyleNotes: fields.playStyleNotes ?? null,
          accessibilityNotes: fields.accessibilityNotes ?? null,
          startsAt: fields.startsAt as Date,
          endsAt: fields.endsAt as Date,
          capacity: input.capacity,
          hostParticipates,
        },
        creationKey: key,
        creationDigest: digest,
        now,
      });
      await store.writeFormat(tx, sessionId, format, false);
      await store.writeGroups(tx, sessionId, format.plan);
      if (hostParticipates) await store.approveHost(tx, sessionId, userId, now);
      return sessionId;
    });
    return this.detailAfterWrite(id, userId);
  }

  checkMembershipCap(tx: Sql, userId: string, now: Date) {
    return rules.checkMembershipCap(tx, userId, now);
  }

  /**
   * Loads a session for a host-only mutation under the session lock: hides
   * drafts of others, forbids visible sessions of others.
   */
  lockOwned(tx: Sql, userId: string, sessionId: string) {
    return rules.lockOwned(tx, userId, sessionId);
  }

  ensureOpen(row: store.SessionRow, now: Date) {
    rules.ensureOpen(row, now);
  }

  ensureVersion(row: store.SessionRow, expected: number) {
    rules.ensureVersion(row, expected);
  }

  async update(
    userId: string,
    ip: string,
    sessionId: string,
    input: UpdateSessionRequestDto,
  ): Promise<SessionDto> {
    const fields = checkFields(input);
    const transaction = await this.transaction();
    let reschedule: CompletionTarget | null = null;
    let events = new Set<string>();
    await transaction(async (tx) => {
      events = collectEvents(tx);
      const now = this.clock();
      await authStore.lockUser(tx, userId);
      const row = await this.lockOwned(tx, userId, sessionId);
      await this.throttle(
        tx,
        [
          ...this.writeBuckets(userId, ip),
          [`session-edit:${sessionId}`, SESSION_THROTTLES.editsPerSession],
        ],
        now,
      );
      this.ensureOpen(row, now);
      this.ensureVersion(row, input.expectedVersion);

      const changes: Record<string, unknown> = {};
      const startsAt = fields.startsAt ?? row.starts_at;
      const endsAt = fields.endsAt ?? row.ends_at;
      if (fields.startsAt || fields.endsAt) {
        checkSchedule(startsAt, endsAt, now);
        changes.starts_at = startsAt;
        changes.ends_at = endsAt;
        if (endsAt.getTime() !== row.ends_at.getTime()) {
          changes.completion_generation = row.completion_generation + 1;
          if (row.lifecycle === 'published')
            reschedule = {
              sessionId,
              generation: row.completion_generation + 1,
              endsAt: endsAt.toISOString(),
            };
        }
      }
      for (const [field, column] of [
        ['title', 'title'],
        ['description', 'description'],
        ['playLanguage', 'play_language'],
        ['playStyleNotes', 'play_style_notes'],
        ['accessibilityNotes', 'accessibility_notes'],
      ] as const) {
        if (fields[field] !== undefined) changes[column] = fields[field];
      }

      const capacity = input.capacity ?? row.capacity;
      const hostParticipates = input.hostParticipates ?? row.host_participates;
      const hostSeat = row.host_participates ? 1 : 0;
      const confirmedAfter =
        row.confirmed - hostSeat + (hostParticipates ? 1 : 0);
      if (confirmedAfter > capacity) {
        throw hostParticipates && !row.host_participates
          ? new ApiException(
              ErrorCode.TABLE_FULL,
              HttpStatus.CONFLICT,
              'There are no seats left',
            )
          : err(ErrorCode.CONFLICT, HttpStatus.CONFLICT, [
              { field: 'capacity', constraints: ['belowConfirmed'] },
            ]);
      }
      let format: ValidFormat | null = null;
      if (input.formatSelection !== undefined || input.capacity !== undefined)
        format = requireFormat(
          validateFormatSelection(
            FORMAT_CATALOGUE,
            input.formatSelection ?? row.format_selection,
            capacity,
          ),
        );
      if (input.capacity !== undefined) changes.capacity = capacity;
      if (input.hostParticipates !== undefined)
        changes.host_participates = hostParticipates;

      if (input.venueId !== undefined && input.venueId !== row.venue_id) {
        const venue = await places.findOwnedVenue(tx, userId, input.venueId);
        if (!venue)
          throw invalid([{ field: 'venueId', constraints: ['notFound'] }]);
        changes.venue_id = venue.id;
        changes.city_id = venue.city_id;
        changes.timezone = venue.timezone;
        await store.writeLocation(tx, sessionId, venue, true);
      }

      await store.updateSession(tx, sessionId, changes, now);
      if (format) {
        await store.writeFormat(tx, sessionId, format, true);
        await store.writeGroups(tx, sessionId, format.plan);
      }
      if (hostParticipates && !row.host_participates)
        await this.checkMembershipCap(tx, userId, now);
      if (!hostParticipates && row.host_participates)
        await store.withdrawHost(tx, sessionId, userId, now);
      if (hostParticipates && (!row.host_participates || format))
        await store.approveHost(tx, sessionId, userId, now);
      if (row.lifecycle === 'published')
        await emitSessionEvent(
          tx,
          sessionId,
          await memberIds(tx, sessionId),
          'session.updated',
          userId,
          now,
        );
    });
    if (reschedule) await this.completion.schedule(reschedule);
    await this.push.dispatch({ eventIds: [...events] });
    return this.detailAfterWrite(sessionId, userId);
  }

  async publish(
    userId: string,
    ip: string,
    sessionId: string,
    expectedVersion: number,
  ): Promise<SessionDto> {
    const transaction = await this.transaction();
    const completion = await transaction(async (tx) => {
      const now = this.clock();
      await authStore.lockUser(tx, userId);
      const row = await this.lockOwned(tx, userId, sessionId);
      await this.throttle(tx, this.writeBuckets(userId, ip), now);
      this.ensureOpen(row, now);
      this.ensureVersion(row, expectedVersion);
      if (row.lifecycle !== 'draft')
        throw err(ErrorCode.CONFLICT, HttpStatus.CONFLICT, [
          { field: 'lifecycle', constraints: ['notDraft'] },
        ]);
      // city_id is always set: venues require a resolved canonical city.
      checkSchedule(row.starts_at, row.ends_at, now);
      requireFormat(
        validateFormatSelection(
          FORMAT_CATALOGUE,
          row.format_selection,
          row.capacity,
        ),
      );
      if (
        (await store.countHosted(tx, userId, 'published', now)) >=
        SESSION_LIMITS.published
      )
        throw new ApiException(
          ErrorCode.PUBLISHED_LIMIT_REACHED,
          HttpStatus.CONFLICT,
          'You have reached the maximum number of published games',
        );
      await store.updateSession(
        tx,
        sessionId,
        { lifecycle: 'published', published_at: now },
        now,
      );
      return {
        sessionId,
        generation: row.completion_generation,
        endsAt: row.ends_at.toISOString(),
      };
    });
    await this.completion.schedule(completion);
    return this.detailAfterWrite(sessionId, userId);
  }

  /** Safety action: latest state, idempotent, separate quota bucket. */
  async cancel(
    userId: string,
    ip: string,
    sessionId: string,
  ): Promise<SessionDto> {
    const transaction = await this.transaction();
    let events = new Set<string>();
    await transaction(async (tx) => {
      events = collectEvents(tx);
      const now = this.clock();
      await authStore.lockUser(tx, userId);
      const row = await this.lockOwned(tx, userId, sessionId);
      if (row.lifecycle === 'cancelled') return;
      await this.throttle(
        tx,
        [
          [`safety:user:${userId}`, SESSION_THROTTLES.safetyUser],
          [`safety:ip:${this.ip(ip)}`, SESSION_THROTTLES.safetyIp],
        ],
        now,
      );
      this.ensureOpen(row, now);
      await store.updateSession(
        tx,
        sessionId,
        {
          lifecycle: 'cancelled',
          cancel_reason: 'HOST_CANCELLED',
          cancelled_at: now,
          completion_generation: row.completion_generation + 1,
        },
        now,
      );
      await emitSessionEvent(
        tx,
        sessionId,
        await memberIds(tx, sessionId),
        'session.cancelled',
        userId,
        now,
      );
    });
    await this.push.dispatch({ eventIds: [...events] });
    return this.detailAfterWrite(sessionId, userId);
  }

  async detail(
    userId: string,
    ip: string,
    sessionId: string,
  ): Promise<SessionDto> {
    await this.admitRead(userId, ip);
    return this.detailAfterWrite(sessionId, userId);
  }

  async detailAfterWrite(
    sessionId: string,
    userId: string,
  ): Promise<SessionDto> {
    const transaction = await this.transaction();
    return transaction(async (tx) => {
      const now = this.clock();
      const row = await store.findSession(tx, sessionId);
      if (!row) throw notFound();
      const viewer = await this.viewerOf(tx, row, userId, now);
      if (!viewer) throw notFound();
      const groups = await store.listGroups(tx, sessionId);
      const assignments = await store.listAssignments(tx, sessionId);
      const own = await participation.findOwn(tx, sessionId, userId);
      return this.toDetail(row, viewer, groups, assignments, own);
    });
  }

  /** null = not visible (drafts of others, others' history). */
  private async viewerOf(
    tx: Sql,
    row: store.SessionRow,
    userId: string,
    now: Date,
  ): Promise<Viewer | null> {
    if (row.host_id === userId) return 'host';
    if (row.lifecycle === 'draft') return null;
    const own = await store.findParticipation(tx, row.id, userId);
    const role: Viewer =
      own?.status === 'approved'
        ? 'participant'
        : own?.status === 'pending'
          ? 'requester'
          : 'visitor';
    const active =
      row.lifecycle === 'published' && row.ends_at.getTime() > now.getTime();
    if (!active && !own) return null;
    // Unavailable hosts and block relations hide the game from outsiders;
    // a player keeps seeing their own record.
    if (!own && !(await this.reachableHost(tx, row.host_id, userId)))
      return null;
    return role;
  }

  /** Host account active and no block in either direction with the viewer. */
  private async reachableHost(tx: Sql, hostId: string, userId: string) {
    if ((await rules.userStatus(tx, hostId)) !== 'active') return false;
    return !(await blockRelation(tx, hostId, userId));
  }

  async location(
    userId: string,
    ip: string,
    sessionId: string,
  ): Promise<SessionLocationDto> {
    await this.admitRead(userId, ip);
    const transaction = await this.transaction();
    return transaction(async (tx) => {
      const now = this.clock();
      const row = await store.findSession(tx, sessionId);
      if (!row) throw notFound();
      const viewer = await this.viewerOf(tx, row, userId, now);
      if (!viewer) throw notFound();
      const active =
        (row.lifecycle === 'published' ||
          (row.lifecycle === 'draft' && viewer === 'host')) &&
        row.ends_at.getTime() > now.getTime();
      if (!active || (viewer !== 'host' && viewer !== 'participant'))
        throw err(ErrorCode.FORBIDDEN, HttpStatus.FORBIDDEN);
      if (
        viewer === 'participant' &&
        !(await this.reachableHost(tx, row.host_id, userId))
      )
        throw err(ErrorCode.FORBIDDEN, HttpStatus.FORBIDDEN);
      const location = await store.findLocation(tx, sessionId);
      return {
        venueName: location.venue_name,
        venueCategory: location.venue_category,
        address: location.address,
        latitude: Number(location.latitude),
        longitude: Number(location.longitude),
      };
    });
  }

  async mine(
    userId: string,
    ip: string,
    query: MySessionsQueryDto,
  ): Promise<SessionListDto> {
    await this.admitRead(userId, ip);
    const role = query.role ?? 'hosted';
    const transaction = await this.transaction();
    const rows = await transaction((tx) =>
      store.listMine(
        tx,
        userId,
        role,
        query.status === 'history',
        this.clock(),
      ),
    );
    const viewer: Viewer =
      role === 'hosted'
        ? 'host'
        : role === 'requested'
          ? 'requester'
          : 'participant';
    return { sessions: rows.map((row) => this.toCard(row, viewer)) };
  }

  private toCard(row: store.SessionRow, viewer: Viewer): SessionCardDto {
    return sessionCard(row, viewer);
  }

  private toDetail(
    row: store.SessionRow,
    viewer: Viewer,
    groups: store.GroupRow[],
    assignments: store.AssignmentRow[],
    own: participation.ParticipationRow | null,
  ): SessionDto {
    const unassigned = row.confirmed - assignments.length;
    return Object.assign(this.toCard(row, viewer), {
      version: row.version,
      host: { id: row.host_id, displayName: row.host_display_name },
      description: row.description,
      playLanguage: row.play_language,
      playStyleNotes: row.play_style_notes,
      accessibilityNotes: row.accessibility_notes,
      venue:
        viewer === 'host' && row.venue_name && row.venue_category
          ? {
              id: row.venue_id,
              name: row.venue_name,
              category: row.venue_category,
            }
          : null,
      formatSelection: row.format_selection as unknown as Record<
        string,
        unknown
      >,
      groups: groups.map((g) => {
        const assigned = assignments.filter(
          (a) => a.group_index === g.group_index,
        ).length;
        return {
          index: g.group_index,
          size: g.size,
          teams: g.teams,
          roles: g.roles,
          assigned,
          readiness:
            assigned >= g.size
              ? 'ready'
              : unassigned > 0
                ? 'needs-assignments'
                : 'waiting-for-players',
        };
      }),
      cancelReason: row.cancel_reason,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      publishedAt: iso(row.published_at),
      ownParticipation: own
        ? {
            id: own.id,
            status: own.status,
            requestedAt: own.requested_at.toISOString(),
            decidedAt: iso(own.decided_at),
            assignment: slotView(own),
          }
        : null,
    });
  }
}
