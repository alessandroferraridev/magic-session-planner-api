import type { Sql } from '../commands/command-store.js';
import type { CityCandidate } from './geocoder.js';

export interface VenueRow {
  id: string;
  owner_id: string;
  name: string;
  category: 'public_space' | 'private_home';
  city_id: string;
  city_name: string;
  country_code: string;
  timezone: string;
  accessibility_notes: string | null;
  revision: number;
  created_at: Date;
  updated_at: Date;
  address: string;
  latitude: number;
  longitude: number;
}

const point = (lonParam: string, latParam: string) =>
  `ST_SetSRID(ST_MakePoint(${lonParam}, ${latParam}), 4326)::geography`;

/** Returns the canonical city row, creating it on first use. */
export async function upsertCity(
  tx: Sql,
  city: CityCandidate,
): Promise<{ id: string }> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO cities (provider, provider_place_id, name, country_code, timezone, centroid)
     VALUES ($1, $2, $3, $4, $5, ${point('$6', '$7')})
     ON CONFLICT (provider, provider_place_id) DO UPDATE SET provider = cities.provider
     RETURNING id`,
    [
      city.provider,
      city.providerPlaceId,
      city.name,
      city.countryCode,
      city.timezone,
      city.longitude,
      city.latitude,
    ],
  );
  return rows[0] as { id: string };
}

const VENUE_SELECT = `
  SELECT v.id, v.owner_id, v.name, v.category, v.city_id, c.name AS city_name,
         c.country_code, v.timezone, v.accessibility_notes, v.revision,
         v.created_at, v.updated_at, l.address,
         ST_Y(l.point::geometry) AS latitude, ST_X(l.point::geometry) AS longitude
    FROM venues v
    JOIN cities c ON c.id = v.city_id
    JOIN venue_locations l ON l.venue_id = v.id`;

export async function listVenues(tx: Sql, ownerId: string) {
  const { rows } = await tx.query<VenueRow>(
    `${VENUE_SELECT} WHERE v.owner_id = $1 ORDER BY v.created_at, v.id`,
    [ownerId],
  );
  return rows;
}

export async function findOwnedVenue(
  tx: Sql,
  ownerId: string,
  venueId: string,
  forUpdate = false,
): Promise<VenueRow | null> {
  const { rows } = await tx.query<VenueRow>(
    `${VENUE_SELECT} WHERE v.id = $1 AND v.owner_id = $2${forUpdate ? ' FOR UPDATE OF v' : ''}`,
    [venueId, ownerId],
  );
  return rows[0] ?? null;
}

export async function countVenues(tx: Sql, ownerId: string): Promise<number> {
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM venues WHERE owner_id = $1`,
    [ownerId],
  );
  return (rows[0] as { n: number }).n;
}

export interface VenueValues {
  name: string;
  category: 'public_space' | 'private_home';
  cityId: string;
  timezone: string;
  accessibilityNotes: string | null;
  address: string;
  latitude: number;
  longitude: number;
}

export async function insertVenue(
  tx: Sql,
  ownerId: string,
  v: VenueValues,
  now: Date,
): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO venues (owner_id, name, category, city_id, timezone, accessibility_notes,
                         created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $7) RETURNING id`,
    [
      ownerId,
      v.name,
      v.category,
      v.cityId,
      v.timezone,
      v.accessibilityNotes,
      now,
    ],
  );
  const id = (rows[0] as { id: string }).id;
  await tx.query(
    `INSERT INTO venue_locations (venue_id, revision, address, point)
     VALUES ($1, 1, $2, ${point('$3', '$4')})`,
    [id, v.address, v.longitude, v.latitude],
  );
  return id;
}

export async function updateVenue(
  tx: Sql,
  venueId: string,
  v: VenueValues,
  now: Date,
): Promise<void> {
  const { rows } = await tx.query<{ revision: number }>(
    `UPDATE venues SET name = $2, category = $3, city_id = $4, timezone = $5,
            accessibility_notes = $6, revision = revision + 1, updated_at = $7
      WHERE id = $1 RETURNING revision`,
    [
      venueId,
      v.name,
      v.category,
      v.cityId,
      v.timezone,
      v.accessibilityNotes,
      now,
    ],
  );
  await tx.query(
    `UPDATE venue_locations SET revision = $2, address = $3, point = ${point('$4', '$5')}
      WHERE venue_id = $1`,
    [
      venueId,
      (rows[0] as { revision: number }).revision,
      v.address,
      v.longitude,
      v.latitude,
    ],
  );
}

export async function deleteVenue(
  tx: Sql,
  ownerId: string,
  venueId: string,
): Promise<boolean> {
  const { rows } = await tx.query(
    `DELETE FROM venues WHERE id = $1 AND owner_id = $2 RETURNING id`,
    [venueId, ownerId],
  );
  return rows.length > 0;
}
