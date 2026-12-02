import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { keyedHash } from '../auth/auth-crypto.js';
import { AUTH_CLOCK } from '../auth/auth-clock.js';
import { AuthKeysService } from '../auth/auth-keys.service.js';
import { rateLimited } from '../auth/auth-proofs.service.js';
import * as authStore from '../auth/auth-store.js';
import { hit, type ThrottleRule } from '../auth/throttle.js';
import { typeormTransactionRunner } from '../commands/typeorm-transaction.js';
import {
  ApiException,
  ErrorCode,
  type FieldError,
} from '../common/errors/api-error.js';
import { publicTextIssue } from '../common/validation/public-text-filter.js';
import { checkText } from '../common/validation/text-rules.js';
import { DatabaseConnection } from '../database/database-connection.js';
import { FORMAT_CATALOGUE } from './catalogue/catalogue.js';
import {
  normalizeSearchText,
  resolveFormatName,
} from './catalogue/catalogue-rules.js';
import { buildClientMetadata } from './catalogue/client-metadata.js';
import type { FormatCatalogue } from './catalogue/types.js';
import type {
  FormatCatalogueDto,
  FormatQueryDto,
  FormatRevisionDto,
  FormatSuggestionDto,
  FormatSuggestionRequestDto,
} from './formats.dto.js';

export const SUGGESTION_RULES = {
  user: { limit: 2, windowMs: 24 * 60 * 60 * 1000 },
  ip: { limit: 10, windowMs: 24 * 60 * 60 * 1000 },
} as const satisfies Record<string, ThrottleRule>;
export const MAX_OPEN_SUGGESTIONS = 5;
const SUGGESTION_TTL_MS = 90 * 24 * 60 * 60 * 1000;

/** Catalogue reads and private format suggestions. */
@Injectable()
export class FormatsService {
  readonly catalogue: FormatCatalogue = FORMAT_CATALOGUE;
  private readonly metadata = buildClientMetadata(FORMAT_CATALOGUE);

  constructor(
    private readonly database: DatabaseConnection,
    private readonly keys: AuthKeysService,
    @Inject(AUTH_CLOCK) private readonly clock: () => Date,
  ) {}

  /** Strong validator for conditional requests: one per catalogue revision. */
  get etag(): string {
    return `"formats-${this.catalogue.revision}-${this.catalogue.schemaVersion}"`;
  }

  list(query: FormatQueryDto): FormatCatalogueDto {
    const { metadata } = this;
    let formats = metadata.formats;
    let resolution: FormatCatalogueDto['resolution'];
    if (query.q !== undefined) {
      const text = checkText(query.q, 2, 100);
      if (!text.ok)
        throw new ApiException(
          ErrorCode.VALIDATION_FAILED,
          HttpStatus.BAD_REQUEST,
          'Request validation failed',
          [{ field: 'q', constraints: [text.reason] }],
        );
      const resolved = resolveFormatName(this.catalogue, text.value);
      resolution =
        resolved.kind === 'choice'
          ? { ...resolved, codes: [...resolved.codes] }
          : { ...resolved };
      const key = normalizeSearchText(text.value);
      const exact = new Set(
        resolved.kind === 'exact'
          ? [resolved.code]
          : resolved.kind === 'choice'
            ? resolved.codes
            : [],
      );
      formats = formats.filter(
        (f) =>
          exact.has(f.code) ||
          normalizeSearchText(f.label.en).includes(key) ||
          normalizeSearchText(f.label.it).includes(key) ||
          normalizeSearchText(f.code).includes(key),
      );
    }
    if (query.family)
      formats = formats.filter((f) =>
        (f.families as string[]).includes(query.family as string),
      );
    if (query.medium)
      formats = formats.filter((f) =>
        f.profiles.some((p) =>
          (p.media as string[]).includes(query.medium as string),
        ),
      );
    if (query.lifecycle)
      formats = formats.filter((f) => f.lifecycle === query.lifecycle);
    if (query.limit) formats = formats.slice(0, query.limit);
    return {
      revision: metadata.revision,
      schemaVersion: metadata.schemaVersion,
      formats: formats as FormatCatalogueDto['formats'],
      aliases: metadata.aliases as FormatCatalogueDto['aliases'],
      officialHub: metadata.officialHub,
      ...(resolution
        ? { resolution: resolution as FormatCatalogueDto['resolution'] }
        : {}),
    };
  }

  /** Immutable revision read; only published revisions exist. */
  revision(code: string, revision: string): FormatRevisionDto {
    const format = this.metadata.formats.find((f) => f.code === code);
    if (!format || revision !== this.metadata.revision)
      throw new ApiException(
        ErrorCode.NOT_FOUND,
        HttpStatus.NOT_FOUND,
        'Resource not found',
      );
    return {
      revision: this.metadata.revision,
      schemaVersion: this.metadata.schemaVersion,
      format: format as FormatRevisionDto['format'],
    };
  }

  async suggest(
    userId: string,
    ip: string,
    input: FormatSuggestionRequestDto,
  ): Promise<FormatSuggestionDto> {
    const errors: FieldError[] = [];
    const content: FieldError[] = [];
    const field = (
      name: string,
      value: string | undefined,
      min: number,
      max: number,
      multiline = false,
    ) => {
      if (value === undefined) return null;
      const check = checkText(value, min, max, { multiline });
      if (!check.ok) {
        errors.push({ field: name, constraints: [check.reason] });
        return null;
      }
      if (publicTextIssue(check.value))
        content.push({ field: name, constraints: ['contentNotAllowed'] });
      return check.value;
    };
    const name = field('name', input.name, 2, 80);
    const authority = field(
      'authorityReference',
      input.authorityReference,
      2,
      200,
    );
    const rationale = field('rationale', input.rationale, 2, 1000, true);
    if (errors.length > 0)
      throw new ApiException(
        ErrorCode.VALIDATION_FAILED,
        HttpStatus.BAD_REQUEST,
        'Request validation failed',
        errors,
      );
    if (content.length > 0)
      throw new ApiException(
        ErrorCode.CONTENT_NOT_ALLOWED,
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Content is not allowed',
        content,
      );

    const transaction = await this.transaction();
    const now = this.clock();
    await transaction(async (tx) => {
      for (const [bucket, rule] of [
        [`suggest:user:${userId}`, SUGGESTION_RULES.user],
        [
          `suggest:ip:${keyedHash(this.keys.hashKey, `ip:${ip}`)}`,
          SUGGESTION_RULES.ip,
        ],
      ] as const) {
        const result = await hit(tx, bucket, rule, now);
        if (!result.allowed) throw rateLimited(result.retryAfterSeconds);
      }
    });
    return transaction(async (tx) => {
      await authStore.lockUser(tx, userId);
      const { rows: open } = await tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM format_suggestions
          WHERE submitter_id = $1 AND state IN ('pending', 'reviewing') AND expires_at > $2`,
        [userId, now],
      );
      if ((open[0] as { n: number }).n >= MAX_OPEN_SUGGESTIONS)
        throw new ApiException(
          ErrorCode.SUGGESTION_LIMIT_REACHED,
          HttpStatus.CONFLICT,
          'You already have the maximum number of open suggestions',
        );
      const expiresAt = new Date(now.getTime() + SUGGESTION_TTL_MS);
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO format_suggestions
           (submitter_id, name, authority_reference, rationale, created_at, updated_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $5, $6) RETURNING id`,
        [userId, name, authority, rationale, now, expiresAt],
      );
      return {
        id: (rows[0] as { id: string }).id,
        state: 'pending',
        createdAt: now.toISOString(),
        expiresAt: expiresAt.toISOString(),
      };
    });
  }

  private async transaction() {
    return typeormTransactionRunner(await this.database.ensureInitialized());
  }
}
