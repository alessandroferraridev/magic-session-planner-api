import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { keyedHash } from '../auth/auth-crypto.js';
import { AUTH_CLOCK } from '../auth/auth-clock.js';
import { AuthKeysService } from '../auth/auth-keys.service.js';
import { rateLimited } from '../auth/auth-proofs.service.js';
import { hit, type ThrottleRule } from '../auth/throttle.js';
import { typeormTransactionRunner } from '../commands/typeorm-transaction.js';
import { ApiException, ErrorCode } from '../common/errors/api-error.js';
import { DatabaseConnection } from '../database/database-connection.js';
import {
  GEOCODER,
  GeocodingUnavailableError,
  type Geocoder,
} from '../places/geocoder.js';
import * as places from '../places/places-store.js';
import { PLACES_THROTTLES } from '../places/places.service.js';
import { sessionCard, type Viewer } from '../sessions/sessions.service.js';
import * as store from './discovery-store.js';
import {
  DISCOVERY_LIMITS,
  type DiscoveryCardDto,
  type DiscoverySearchRequestDto,
  type DiscoverySearchResponseDto,
} from './discovery.dto.js';

const DAY = 86_400_000;

/** data-and-api.md "Validation and admission limits": discovery. */
export const DISCOVERY_THROTTLES = {
  user: { limit: 20, windowMs: 60_000 },
  ip: { limit: 60, windowMs: 60_000 },
} as const satisfies Record<string, ThrottleRule>;

const invalid = (field: string, constraint: string) =>
  new ApiException(
    ErrorCode.VALIDATION_FAILED,
    HttpStatus.BAD_REQUEST,
    'Request validation failed',
    [{ field, constraints: [constraint] }],
  );

const VIEWER: Record<string, Viewer> = {
  approved: 'participant',
  pending: 'requester',
};

/**
 * Nearby city-level discovery from the current device position. The position
 * is used once to resolve the canonical city and is never stored or logged;
 * only city centroids drive filtering and ranking.
 */
@Injectable()
export class DiscoveryService {
  constructor(
    private readonly database: DatabaseConnection,
    private readonly keys: AuthKeysService,
    @Inject(GEOCODER) private readonly geocoder: Geocoder,
    @Inject(AUTH_CLOCK) private readonly clock: () => Date,
  ) {}

  private async transaction() {
    return typeormTransactionRunner(await this.database.ensureInitialized());
  }

  /** Commits the admission counters before the provider call. */
  private async admit(userId: string, ip: string) {
    const ipKey = keyedHash(this.keys.hashKey, `ip:${ip}`);
    const buckets: [string, ThrottleRule][] = [
      [`discovery:user:${userId}`, DISCOVERY_THROTTLES.user],
      [`discovery:ip:${ipKey}`, DISCOVERY_THROTTLES.ip],
      ['geo:global', PLACES_THROTTLES.geocodingGlobal],
    ];
    const transaction = await this.transaction();
    await transaction(async (tx) => {
      const now = this.clock();
      for (const [bucket, rule] of buckets) {
        const result = await hit(tx, bucket, rule, now);
        if (!result.allowed) throw rateLimited(result.retryAfterSeconds);
      }
    });
  }

  private window(input: DiscoverySearchRequestDto, now: Date) {
    const requested = input.startsAfter ? new Date(input.startsAfter) : now;
    const after = requested.getTime() < now.getTime() ? now : requested;
    const before = input.startsBefore
      ? new Date(input.startsBefore)
      : new Date(after.getTime() + DISCOVERY_LIMITS.windowDays.default * DAY);
    if (before.getTime() <= after.getTime())
      throw invalid('startsBefore', 'after-start');
    if (
      before.getTime() - after.getTime() >
      DISCOVERY_LIMITS.windowDays.max * DAY
    )
      throw invalid('startsBefore', 'window-too-long');
    return { after, before };
  }

  async search(
    userId: string,
    ip: string,
    input: DiscoverySearchRequestDto,
  ): Promise<DiscoverySearchResponseDto> {
    const { after, before } = this.window(input, this.clock());
    await this.admit(userId, ip);
    let city;
    try {
      city = await this.geocoder.resolveCity(
        input.latitude,
        input.longitude,
        input.language ?? 'en',
      );
    } catch (error) {
      if (error instanceof GeocodingUnavailableError)
        throw new ApiException(
          ErrorCode.GEOCODING_UNAVAILABLE,
          HttpStatus.SERVICE_UNAVAILABLE,
          'Location lookup is temporarily unavailable',
        );
      throw error;
    }
    if (!city)
      throw new ApiException(
        ErrorCode.CITY_UNRESOLVED,
        HttpStatus.UNPROCESSABLE_ENTITY,
        'No city could be found for this location',
      );
    const radiusKm = input.radiusKm ?? DISCOVERY_LIMITS.radiusKm.default;
    const limit = input.limit ?? DISCOVERY_LIMITS.pageSize.default;
    const offset = input.offset ?? 0;
    const transaction = await this.transaction();
    return transaction(async (tx) => {
      const { id: cityId } = await places.upsertCity(tx, city);
      const rows = await store.searchSessions(tx, {
        originCityId: cityId,
        radiusMeters: radiusKm * 1000,
        viewerId: userId,
        startsAfter: after,
        startsBefore: before,
        minAvailableSeats: input.minAvailableSeats ?? 1,
        formatCodes: input.formatCodes ?? [],
        families: input.families ?? [],
        modifierCodes: input.modifierCodes ?? [],
        mediums: input.mediums ?? [],
        playIntents: input.playIntents ?? [],
        playLanguages: input.playLanguages ?? [],
        limit: limit + 1,
        offset,
      });
      const page = rows.slice(0, limit);
      return {
        origin: { id: cityId, name: city.name, countryCode: city.countryCode },
        radiusKm,
        sessions: page.map((row): DiscoveryCardDto => {
          const viewer: Viewer =
            row.host_id === userId
              ? 'host'
              : (VIEWER[row.viewer_status ?? ''] ?? 'visitor');
          return Object.assign(sessionCard(row, viewer), {
            host: { id: row.host_id, displayName: row.host_display_name },
            playLanguage: row.play_language,
            version: row.version,
          });
        }),
        nextOffset: rows.length > limit ? offset + limit : null,
      };
    });
  }
}
