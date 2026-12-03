import type { Sql } from '../commands/command-store.js';
import type {
  FormatSelection,
  SelectionResult,
  SlotPlan,
} from '../formats/selection/format-selection.js';
import type { VenueRow } from '../places/places-store.js';

export type Lifecycle = 'draft' | 'published' | 'cancelled' | 'completed';

export interface SessionRow {
  id: string;
  host_id: string;
  host_display_name: string | null;
  host_participates: boolean;
  venue_id: string | null;
  city_id: string | null;
  city_name: string | null;
  country_code: string | null;
  title: string;
  description: string | null;
  play_language: string;
  play_style_notes: string | null;
  accessibility_notes: string | null;
  starts_at: Date;
  ends_at: Date;
  timezone: string;
  capacity: number;
  lifecycle: Lifecycle;
  version: number;
  completion_generation: number;
  cancel_reason: string | null;
  creation_key: string;
  creation_digest: string;
  created_at: Date;
  updated_at: Date;
  published_at: Date | null;
  cancelled_at: Date | null;
  confirmed: number;
  format_selection: FormatSelection;
  format_code: string;
  base_code: string | null;
  modifier_codes: string[];
  families: string[];
  custom_label: string | null;
  venue_name: string | null;
  venue_category: 'public_space' | 'private_home' | null;
}

export interface GroupRow {
  id: string;
  group_index: number;
  size: number;
  teams: { index: number; size: number }[];
  roles: { role: string; perGame: number }[];
}

export interface AssignmentRow {
  participation_id: string;
  user_id: string;
  group_index: number;
  team_index: number | null;
  role: string | null;
}

export const SESSION_SELECT = `
  SELECT s.*, u.display_name AS host_display_name,
         c.name AS city_name, c.country_code,
         f.selection AS format_selection, f.format_code, f.base_code,
         f.modifier_codes, f.families, f.custom_label,
         l.venue_name, l.venue_category,
         (SELECT count(*)::int FROM participations p
           WHERE p.session_id = s.id AND p.status = 'approved') AS confirmed
    FROM sessions s
    JOIN users u ON u.id = s.host_id
    JOIN session_formats f ON f.session_id = s.id
    LEFT JOIN cities c ON c.id = s.city_id
    LEFT JOIN session_locations l ON l.session_id = s.id`;

export async function findSession(
  tx: Sql,
  id: string,
): Promise<SessionRow | null> {
  const { rows } = await tx.query<SessionRow>(
    `${SESSION_SELECT} WHERE s.id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

/** Session lock (data-and-api.md lock order: actor user, then sessions). */
export async function lockSession(tx: Sql, id: string): Promise<boolean> {
  const { rows } = await tx.query(
    `SELECT id FROM sessions WHERE id = $1 FOR UPDATE`,
    [id],
  );
  return rows.length > 0;
}

export async function findByCreationKey(
  tx: Sql,
  hostId: string,
  key: string,
): Promise<{ id: string; creation_digest: string } | null> {
  const { rows } = await tx.query<{ id: string; creation_digest: string }>(
    `SELECT id, creation_digest FROM sessions WHERE host_id = $1 AND creation_key = $2`,
    [hostId, key],
  );
  return rows[0] ?? null;
}

export async function countHosted(
  tx: Sql,
  hostId: string,
  lifecycle: 'draft' | 'published',
  now: Date,
): Promise<number> {
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM sessions
      WHERE host_id = $1 AND lifecycle = $2 AND ends_at > $3`,
    [hostId, lifecycle, now],
  );
  return (rows[0] as { n: number }).n;
}

/** Pending/approved memberships in sessions that have not ended. */
export async function countActiveMemberships(
  tx: Sql,
  userId: string,
  now: Date,
): Promise<number> {
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM participations p
       JOIN sessions s ON s.id = p.session_id
      WHERE p.user_id = $1 AND p.status IN ('pending', 'approved')
        AND s.lifecycle IN ('draft', 'published') AND s.ends_at > $2`,
    [userId, now],
  );
  return (rows[0] as { n: number }).n;
}

export interface SessionValues {
  title: string;
  description: string | null;
  playLanguage: string;
  playStyleNotes: string | null;
  accessibilityNotes: string | null;
  startsAt: Date;
  endsAt: Date;
  capacity: number;
  hostParticipates: boolean;
}

export async function insertSession(
  tx: Sql,
  input: {
    hostId: string;
    venue: VenueRow;
    values: SessionValues;
    creationKey: string;
    creationDigest: string;
    now: Date;
  },
): Promise<string> {
  const { hostId, venue, values: v, now } = input;
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO sessions
       (host_id, host_participates, venue_id, city_id, title, description,
        play_language, play_style_notes, accessibility_notes, starts_at, ends_at,
        timezone, capacity, creation_key, creation_digest, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $16)
     RETURNING id`,
    [
      hostId,
      v.hostParticipates,
      venue.id,
      venue.city_id,
      v.title,
      v.description,
      v.playLanguage,
      v.playStyleNotes,
      v.accessibilityNotes,
      v.startsAt,
      v.endsAt,
      venue.timezone,
      v.capacity,
      input.creationKey,
      input.creationDigest,
      now,
    ],
  );
  const id = (rows[0] as { id: string }).id;
  await writeLocation(tx, id, venue, false);
  return id;
}

/** Snapshot of the venue's protected location (edits never move other games). */
export async function writeLocation(
  tx: Sql,
  sessionId: string,
  venue: VenueRow,
  replace: boolean,
): Promise<void> {
  if (replace)
    await tx.query(`DELETE FROM session_locations WHERE session_id = $1`, [
      sessionId,
    ]);
  await tx.query(
    `INSERT INTO session_locations
       (session_id, venue_name, venue_category, venue_revision, address, point)
     VALUES ($1, $2, $3, $4, $5, ST_SetSRID(ST_MakePoint($6, $7), 4326)::geography)`,
    [
      sessionId,
      venue.name,
      venue.category,
      venue.revision,
      venue.address,
      venue.longitude,
      venue.latitude,
    ],
  );
}

type Valid = Extract<SelectionResult, { ok: true }>;

export async function writeFormat(
  tx: Sql,
  sessionId: string,
  format: Valid,
  replace: boolean,
): Promise<void> {
  const s = format.selection;
  const values = [
    sessionId,
    s.formatCode,
    s.formatRevision,
    s.profileCode,
    s.schemaVersion,
    s.medium,
    s.playIntent,
    format.summary.baseCode,
    format.summary.modifierCodes,
    format.summary.families,
    format.summary.customLabel,
    JSON.stringify(s),
  ];
  await tx.query(
    replace
      ? `UPDATE session_formats SET format_code = $2, format_revision = $3, profile_code = $4,
           schema_version = $5, medium = $6, play_intent = $7, base_code = $8,
           modifier_codes = $9, families = $10, custom_label = $11, selection = $12
         WHERE session_id = $1`
      : `INSERT INTO session_formats
           (session_id, format_code, format_revision, profile_code, schema_version, medium,
            play_intent, base_code, modifier_codes, families, custom_label, selection)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    values,
  );
}

/**
 * Applies a slot plan in place: groups keep their IDs by index, removed groups
 * drop their assignments, and team/role assignments that no longer fit are
 * cleared (players are never evicted by a plan change).
 */
export async function writeGroups(
  tx: Sql,
  sessionId: string,
  plan: SlotPlan,
): Promise<void> {
  for (const g of plan.groups) {
    await tx.query(
      `INSERT INTO session_groups (session_id, group_index, size, teams, roles)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (session_id, group_index)
       DO UPDATE SET size = EXCLUDED.size, teams = EXCLUDED.teams, roles = EXCLUDED.roles`,
      [
        sessionId,
        g.index,
        g.size,
        JSON.stringify(g.teams),
        JSON.stringify(g.roles),
      ],
    );
  }
  await tx.query(
    `DELETE FROM session_groups WHERE session_id = $1 AND group_index > $2`,
    [sessionId, plan.groups.length],
  );
  await tx.query(
    `UPDATE participant_assignments a
        SET team_index = CASE WHEN a.team_index <= jsonb_array_length(g.teams)
                              THEN a.team_index END,
            role = CASE WHEN EXISTS (
                     SELECT 1 FROM jsonb_array_elements(g.roles) r
                      WHERE lower(r->>'role') = lower(a.role)) THEN a.role END
       FROM session_groups g
      WHERE g.id = a.group_id AND a.session_id = $1`,
    [sessionId],
  );
}

export async function listGroups(
  tx: Sql,
  sessionId: string,
): Promise<GroupRow[]> {
  const { rows } = await tx.query<GroupRow>(
    `SELECT id, group_index, size, teams, roles FROM session_groups
      WHERE session_id = $1 ORDER BY group_index`,
    [sessionId],
  );
  return rows;
}

export async function listAssignments(
  tx: Sql,
  sessionId: string,
): Promise<AssignmentRow[]> {
  const { rows } = await tx.query<AssignmentRow>(
    `SELECT a.participation_id, p.user_id, g.group_index, a.team_index, a.role
       FROM participant_assignments a
       JOIN participations p ON p.id = a.participation_id
       JOIN session_groups g ON g.id = a.group_id
      WHERE a.session_id = $1 AND p.status = 'approved'
      ORDER BY g.group_index, a.team_index NULLS LAST, p.requested_at`,
    [sessionId],
  );
  return rows;
}

export async function findParticipation(
  tx: Sql,
  sessionId: string,
  userId: string,
): Promise<{ id: string; status: string; is_host: boolean } | null> {
  const { rows } = await tx.query<{
    id: string;
    status: string;
    is_host: boolean;
  }>(
    `SELECT id, status, is_host FROM participations WHERE session_id = $1 AND user_id = $2`,
    [sessionId, userId],
  );
  return rows[0] ?? null;
}

/**
 * Approves the host's own seat (created or re-approved) and places it in the
 * first group with room: data-and-api.md "a playing host defaults to the
 * first compatible slot".
 */
export async function approveHost(
  tx: Sql,
  sessionId: string,
  hostId: string,
  now: Date,
): Promise<void> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO participations (session_id, user_id, status, is_host, requested_at, decided_at, decided_by)
     VALUES ($1, $2, 'approved', true, $3, $3, $2)
     ON CONFLICT (session_id, user_id)
     DO UPDATE SET status = 'approved', decided_at = $3, decided_by = $2
     RETURNING id`,
    [sessionId, hostId, now],
  );
  const participationId = (rows[0] as { id: string }).id;
  const { rows: slot } = await tx.query<{ id: string; team: number | null }>(
    `SELECT g.id,
            CASE WHEN jsonb_array_length(g.teams) > 0 THEN 1 END AS team
       FROM session_groups g
      WHERE g.session_id = $1
        AND (SELECT count(*) FROM participant_assignments a WHERE a.group_id = g.id) < g.size
      ORDER BY g.group_index LIMIT 1`,
    [sessionId],
  );
  if (!slot[0]) return;
  await tx.query(
    `INSERT INTO participant_assignments (participation_id, session_id, group_id, team_index)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (participation_id) DO NOTHING`,
    [participationId, sessionId, slot[0].id, slot[0].team],
  );
}

/** Host opt-out: withdraws the seat and removes its assignment atomically. */
export async function withdrawHost(
  tx: Sql,
  sessionId: string,
  hostId: string,
  now: Date,
): Promise<void> {
  const { rows } = await tx.query<{ id: string }>(
    `UPDATE participations SET status = 'withdrawn', decided_at = $3
      WHERE session_id = $1 AND user_id = $2 AND status = 'approved'
      RETURNING id`,
    [sessionId, hostId, now],
  );
  if (rows[0])
    await tx.query(
      `DELETE FROM participant_assignments WHERE participation_id = $1`,
      [rows[0].id],
    );
}

export async function updateSession(
  tx: Sql,
  id: string,
  changes: Record<string, unknown>,
  now: Date,
): Promise<void> {
  const entries = Object.entries(changes);
  const sets = entries.map(([column], i) => `${column} = $${i + 3}`);
  await tx.query(
    `UPDATE sessions SET ${[...sets, 'version = version + 1', 'updated_at = $2'].join(', ')}
      WHERE id = $1`,
    [id, now, ...entries.map(([, value]) => value)],
  );
}

export interface LocationRow {
  venue_name: string;
  venue_category: 'public_space' | 'private_home';
  address: string;
  latitude: number;
  longitude: number;
}

/** Every session has a location snapshot (written with the session). */
export async function findLocation(
  tx: Sql,
  sessionId: string,
): Promise<LocationRow> {
  const { rows } = await tx.query<LocationRow>(
    `SELECT venue_name, venue_category, address,
            ST_Y(point::geometry) AS latitude, ST_X(point::geometry) AS longitude
       FROM session_locations WHERE session_id = $1`,
    [sessionId],
  );
  return rows[0] as LocationRow;
}

export type MySessionsRole = 'hosted' | 'requested' | 'confirmed';

export async function listMine(
  tx: Sql,
  userId: string,
  role: MySessionsRole,
  history: boolean,
  now: Date,
): Promise<SessionRow[]> {
  const membership =
    role === 'hosted'
      ? `s.host_id = $1`
      : `EXISTS (SELECT 1 FROM participations p WHERE p.session_id = s.id
                  AND p.user_id = $1 AND NOT p.is_host
                  AND p.status = '${role === 'requested' ? 'pending' : 'approved'}')`;
  const visible = role === 'hosted' ? '' : ` AND s.lifecycle <> 'draft'`;
  const window = history
    ? `(s.lifecycle IN ('cancelled', 'completed') OR s.ends_at <= $2)`
    : `(s.lifecycle IN ('draft', 'published') AND s.ends_at > $2)`;
  const { rows } = await tx.query<SessionRow>(
    `${SESSION_SELECT} WHERE ${membership}${visible} AND ${window}
      ORDER BY s.starts_at ${history ? 'DESC' : 'ASC'}, s.id LIMIT 100`,
    [userId, now],
  );
  return rows;
}
