import type { Sql } from '../commands/command-store.js';
import { SESSION_SELECT, type SessionRow } from '../sessions/sessions-store.js';

export interface DiscoveryQuery {
  originCityId: string;
  radiusMeters: number;
  viewerId: string;
  startsAfter: Date;
  startsBefore: Date;
  minAvailableSeats: number;
  formatCodes: string[];
  families: string[];
  modifierCodes: string[];
  mediums: string[];
  playIntents: string[];
  playLanguages: string[];
  limit: number;
  offset: number;
}

export type DiscoveryRow = SessionRow & { viewer_status: string | null };

/**
 * Published, not yet started sessions whose canonical city is the origin city
 * or a city centroid within the radius (architecture.md "Geographic search").
 * Only city centroids take part in filtering and ranking: exact session points
 * in session_locations are never read here. Ranking is city distance, then
 * start time and ID for stable pages. Facets are OR within, AND across.
 */
export function searchSql(q: DiscoveryQuery): {
  text: string;
  params: unknown[];
} {
  const params: unknown[] = [
    q.originCityId,
    q.radiusMeters,
    q.viewerId,
    q.startsAfter,
    q.startsBefore,
    q.minAvailableSeats,
  ];
  const add = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  const facets: string[] = [];
  if (q.formatCodes.length > 0) {
    const codes = add(q.formatCodes);
    facets.push(
      `(f.format_code = ANY(${codes}) OR f.base_code = ANY(${codes}))`,
    );
  }
  if (q.families.length > 0)
    facets.push(`f.families && ${add(q.families)}::text[]`);
  if (q.modifierCodes.length > 0)
    facets.push(`f.modifier_codes && ${add(q.modifierCodes)}::text[]`);
  if (q.mediums.length > 0) facets.push(`f.medium = ANY(${add(q.mediums)})`);
  if (q.playIntents.length > 0)
    facets.push(`f.play_intent = ANY(${add(q.playIntents)})`);
  if (q.playLanguages.length > 0)
    facets.push(
      `lower(s.play_language) = ANY(${add(q.playLanguages.map((l) => l.toLowerCase()))})`,
    );
  const limit = add(q.limit);
  const offset = add(q.offset);
  const select = SESSION_SELECT.replace(
    'SELECT s.*,',
    `SELECT s.*,
         (SELECT p.status FROM participations p
           WHERE p.session_id = s.id AND p.user_id = $3) AS viewer_status,`,
  );
  return {
    // Nearby cities first, through the centroid GiST index (an OR with the
    // origin would defeat it), then their published sessions through the
    // partial (city_id, starts_at) index.
    text: `WITH origin AS (SELECT id, centroid FROM cities WHERE id = $1),
     nearby AS (
       SELECT c.id AS near_id, ST_Distance(c.centroid, o.centroid) AS near_distance
         FROM cities c, origin o
        WHERE ST_DWithin(c.centroid, o.centroid, $2)
       UNION
       SELECT id, 0 FROM origin
     )
     ${select}
     JOIN nearby n ON n.near_id = s.city_id
     WHERE s.lifecycle = 'published'
       AND s.starts_at > $4 AND s.starts_at < $5
       AND EXISTS (SELECT 1 FROM users hu WHERE hu.id = s.host_id AND hu.status = 'active')
       AND NOT EXISTS (SELECT 1 FROM user_blocks b
                        WHERE (b.owner_id = $3 AND b.blocked_id = s.host_id)
                           OR (b.owner_id = s.host_id AND b.blocked_id = $3))
       AND s.capacity - (SELECT count(*) FROM participations p
                          WHERE p.session_id = s.id AND p.status = 'approved') >= $6
       ${facets.map((facet) => `AND ${facet}`).join('\n       ')}
     ORDER BY n.near_distance, s.starts_at, s.id
     LIMIT ${limit} OFFSET ${offset}`,
    params,
  };
}

export async function searchSessions(
  tx: Sql,
  q: DiscoveryQuery,
): Promise<DiscoveryRow[]> {
  const { text, params } = searchSql(q);
  const { rows } = await tx.query<DiscoveryRow>(text, params);
  return rows;
}
