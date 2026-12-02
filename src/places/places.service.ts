import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { keyedHash } from '../auth/auth-crypto.js';
import { AUTH_CLOCK } from '../auth/auth-clock.js';
import { AuthKeysService } from '../auth/auth-keys.service.js';
import { rateLimited } from '../auth/auth-proofs.service.js';
import * as authStore from '../auth/auth-store.js';
import { hit, type ThrottleRule } from '../auth/throttle.js';
import type { Sql } from '../commands/command-store.js';
import { typeormTransactionRunner } from '../commands/typeorm-transaction.js';
import {
  ApiException,
  ErrorCode,
  type FieldError,
} from '../common/errors/api-error.js';
import { checkText, isTimeZone } from '../common/validation/text-rules.js';
import { DatabaseConnection } from '../database/database-connection.js';
import {
  GEOCODER,
  GeocodingUnavailableError,
  type CityCandidate,
  type Geocoder,
} from './geocoder.js';
import * as store from './places-store.js';
import type {
  CreateVenueRequestDto,
  LocationSearchResponseDto,
  UpdateVenueRequestDto,
  VenueDto,
} from './places.dto.js';

export const MAX_VENUES_PER_USER = 20;

/** data-and-api.md "Validation and admission limits". */
export const PLACES_THROTTLES = {
  geocodingUser: { limit: 10, windowMs: 60_000 },
  geocodingIp: { limit: 30, windowMs: 60_000 },
  /** Global upstream maximum within the Geoapify Free quota. */
  geocodingGlobal: { limit: 5, windowMs: 1_000 },
  writeUser: { limit: 30, windowMs: 60_000 },
  writeIp: { limit: 60, windowMs: 60_000 },
} as const satisfies Record<string, ThrottleRule>;

function invalid(fieldErrors: FieldError[]): ApiException {
  return new ApiException(
    ErrorCode.VALIDATION_FAILED,
    HttpStatus.BAD_REQUEST,
    'Request validation failed',
    fieldErrors,
  );
}

const notFound = () =>
  new ApiException(
    ErrorCode.NOT_FOUND,
    HttpStatus.NOT_FOUND,
    'Resource not found',
  );

/** Host address lookup, canonical cities and owner-managed venues. */
@Injectable()
export class PlacesService {
  constructor(
    private readonly database: DatabaseConnection,
    private readonly keys: AuthKeysService,
    @Inject(GEOCODER) private readonly geocoder: Geocoder,
    @Inject(AUTH_CLOCK) private readonly clock: () => Date,
  ) {}

  private async transaction() {
    return typeormTransactionRunner(await this.database.ensureInitialized());
  }

  private ipBucket(ip: string) {
    return keyedHash(this.keys.hashKey, `ip:${ip}`);
  }

  /** Commits the admission counters before any provider call. */
  private async admit(
    userId: string,
    ip: string,
    kinds: { write?: boolean; geocoding?: boolean },
  ) {
    const buckets: [string, ThrottleRule][] = [];
    const ipKey = this.ipBucket(ip);
    if (kinds.write) {
      buckets.push([`write:user:${userId}`, PLACES_THROTTLES.writeUser]);
      buckets.push([`write:ip:${ipKey}`, PLACES_THROTTLES.writeIp]);
    }
    if (kinds.geocoding) {
      buckets.push([`geo:user:${userId}`, PLACES_THROTTLES.geocodingUser]);
      buckets.push([`geo:ip:${ipKey}`, PLACES_THROTTLES.geocodingIp]);
      buckets.push(['geo:global', PLACES_THROTTLES.geocodingGlobal]);
    }
    const transaction = await this.transaction();
    await transaction(async (tx) => {
      const now = this.clock();
      for (const [bucket, rule] of buckets) {
        const result = await hit(tx, bucket, rule, now);
        if (!result.allowed) throw rateLimited(result.retryAfterSeconds);
      }
    });
  }

  private async geocode<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof GeocodingUnavailableError) {
        throw new ApiException(
          ErrorCode.GEOCODING_UNAVAILABLE,
          HttpStatus.SERVICE_UNAVAILABLE,
          'Address lookup is temporarily unavailable',
        );
      }
      throw error;
    }
  }

  async search(
    userId: string,
    ip: string,
    query: string,
    language: string,
  ): Promise<LocationSearchResponseDto> {
    const text = checkText(query, 3, 200);
    if (!text.ok)
      throw invalid([{ field: 'query', constraints: [text.reason] }]);
    await this.admit(userId, ip, { geocoding: true });
    const results = await this.geocode(() =>
      this.geocoder.search(text.value, language),
    );
    return { results: results.slice(0, 5) };
  }

  private async resolveCity(
    latitude: number,
    longitude: number,
    language: string,
  ): Promise<CityCandidate> {
    const city = await this.geocode(() =>
      this.geocoder.resolveCity(latitude, longitude, language),
    );
    if (!city)
      throw new ApiException(
        ErrorCode.CITY_UNRESOLVED,
        HttpStatus.UNPROCESSABLE_ENTITY,
        'No city could be found for this location',
      );
    return city;
  }

  async list(userId: string): Promise<VenueDto[]> {
    const transaction = await this.transaction();
    const rows = await transaction((tx) => store.listVenues(tx, userId));
    return rows.map(toVenue);
  }

  async create(
    userId: string,
    ip: string,
    input: CreateVenueRequestDto,
  ): Promise<VenueDto> {
    const fields = venueFields(input);
    await this.admit(userId, ip, { write: true, geocoding: true });
    const city = await this.resolveCity(
      input.latitude,
      input.longitude,
      input.language ?? 'en',
    );
    const transaction = await this.transaction();
    return transaction(async (tx) => {
      const now = this.clock();
      await lockActor(tx, userId);
      if ((await store.countVenues(tx, userId)) >= MAX_VENUES_PER_USER) {
        throw new ApiException(
          ErrorCode.VENUE_LIMIT_REACHED,
          HttpStatus.CONFLICT,
          'You have reached the maximum number of saved venues',
        );
      }
      const { id: cityId } = await store.upsertCity(tx, city);
      const id = await store.insertVenue(
        tx,
        userId,
        {
          name: fields.name as string,
          category: input.category,
          cityId,
          timezone: fields.timezone ?? city.timezone,
          accessibilityNotes: fields.accessibilityNotes ?? null,
          address: fields.address as string,
          latitude: input.latitude,
          longitude: input.longitude,
        },
        now,
      );
      return toVenue(
        (await store.findOwnedVenue(tx, userId, id)) as store.VenueRow,
      );
    });
  }

  async update(
    userId: string,
    ip: string,
    venueId: string,
    input: UpdateVenueRequestDto,
  ): Promise<VenueDto> {
    const fields = venueFields(input);
    const moved = input.latitude !== undefined || input.longitude !== undefined;
    if (
      moved &&
      (input.latitude === undefined || input.longitude === undefined)
    ) {
      throw invalid([
        {
          field: input.latitude === undefined ? 'latitude' : 'longitude',
          constraints: ['required'],
        },
      ]);
    }
    await this.admit(userId, ip, { write: true, geocoding: moved });
    const city = moved
      ? await this.resolveCity(
          input.latitude as number,
          input.longitude as number,
          input.language ?? 'en',
        )
      : null;
    const transaction = await this.transaction();
    return transaction(async (tx) => {
      const now = this.clock();
      await lockActor(tx, userId);
      const current = await store.findOwnedVenue(tx, userId, venueId, true);
      if (!current) throw notFound();
      if (current.revision !== input.expectedRevision) {
        throw new ApiException(
          ErrorCode.CONFLICT,
          HttpStatus.CONFLICT,
          'The venue changed since it was loaded',
        );
      }
      const cityId = city
        ? (await store.upsertCity(tx, city)).id
        : current.city_id;
      await store.updateVenue(
        tx,
        venueId,
        {
          name: fields.name ?? current.name,
          category: input.category ?? current.category,
          cityId,
          // A move adopts the new city's timezone unless one is chosen.
          timezone: fields.timezone ?? city?.timezone ?? current.timezone,
          accessibilityNotes:
            input.accessibilityNotes === undefined
              ? current.accessibility_notes
              : (fields.accessibilityNotes ?? null),
          address: fields.address ?? current.address,
          latitude: input.latitude ?? current.latitude,
          longitude: input.longitude ?? current.longitude,
        },
        now,
      );
      return toVenue(
        (await store.findOwnedVenue(tx, userId, venueId)) as store.VenueRow,
      );
    });
  }

  /**
   * Deletes the saved venue and its location. Sessions keep their own
   * protected location snapshots (added with sessions), so active games are
   * not moved or cancelled.
   */
  async remove(userId: string, ip: string, venueId: string): Promise<void> {
    await this.admit(userId, ip, { write: true });
    const transaction = await this.transaction();
    const deleted = await transaction(async (tx) => {
      await lockActor(tx, userId);
      return store.deleteVenue(tx, userId, venueId);
    });
    if (!deleted) throw notFound();
  }
}

/** Business mutations lock the actor's User row first (data-and-api.md). */
async function lockActor(tx: Sql, userId: string) {
  const user = await authStore.lockUser(tx, userId);
  if (!user) throw notFound();
}

interface VenueFieldInput {
  name?: string;
  address?: string;
  timezone?: string;
  accessibilityNotes?: string | null;
}

function venueFields(input: VenueFieldInput) {
  const errors: FieldError[] = [];
  const out: {
    name?: string;
    address?: string;
    timezone?: string;
    accessibilityNotes?: string | null;
  } = {};
  const text = (
    field: 'name' | 'address' | 'accessibilityNotes',
    value: string,
    min: number,
    max: number,
    multiline = false,
  ) => {
    const check = checkText(value, min, max, { multiline });
    if (check.ok) out[field] = check.value;
    else errors.push({ field, constraints: [check.reason] });
  };
  if (input.name !== undefined) text('name', input.name, 2, 80);
  if (input.address !== undefined) text('address', input.address, 1, 500, true);
  if (
    input.accessibilityNotes !== undefined &&
    input.accessibilityNotes !== null
  ) {
    if (input.accessibilityNotes.trim() === '') out.accessibilityNotes = null;
    else text('accessibilityNotes', input.accessibilityNotes, 1, 500, true);
  }
  if (input.timezone !== undefined) {
    if (isTimeZone(input.timezone)) out.timezone = input.timezone;
    else errors.push({ field: 'timezone', constraints: ['timezone'] });
  }
  if (errors.length > 0) throw invalid(errors);
  return out;
}

function toVenue(row: store.VenueRow): VenueDto {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    city: {
      id: row.city_id,
      name: row.city_name,
      countryCode: row.country_code,
    },
    timezone: row.timezone,
    accessibilityNotes: row.accessibility_notes,
    address: row.address,
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    revision: row.revision,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}
