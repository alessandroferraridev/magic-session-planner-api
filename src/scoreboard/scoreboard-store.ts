import type { Sql } from '../commands/command-store.js';

export type GameStatus = 'in_progress' | 'finished' | 'void';

export interface GameRow {
  id: string;
  session_id: string;
  number: number;
  status: GameStatus;
  starting_life: number;
  commander_damage: boolean;
  adjusted: boolean;
  version: number;
  creation_key: string;
  creation_digest: string;
  started_at: Date;
  finished_at: Date | null;
}

export interface SideRow {
  id: string;
  game_id: string;
  position: number;
  label: string | null;
  life: number;
  poison: number;
  placement: number | null;
}

export interface MemberRow {
  id: string;
  game_id: string;
  side_id: string;
  position: number;
  user_id: string | null;
  guest_id: string | null;
  display_name: string | null;
}

export interface DamageRow {
  game_id: string;
  source_member_id: string;
  target_side_id: string;
  amount: number;
}

export interface GuestRow {
  id: string;
  display_name: string;
  in_use: boolean;
}

export interface PlayerRow {
  user_id: string;
  display_name: string | null;
  is_host: boolean;
}

/** Host (playing or not) and approved participants with active accounts. */
export async function listPlayers(
  tx: Sql,
  sessionId: string,
): Promise<PlayerRow[]> {
  const { rows } = await tx.query<PlayerRow>(
    `SELECT u.id AS user_id, u.display_name, true AS is_host
       FROM sessions s JOIN users u ON u.id = s.host_id
      WHERE s.id = $1 AND u.status = 'active'
     UNION ALL
     SELECT u.id, u.display_name, false
       FROM participations p
       JOIN sessions s ON s.id = p.session_id
       JOIN users u ON u.id = p.user_id
      WHERE p.session_id = $1 AND p.status = 'approved'
        AND p.user_id <> s.host_id AND u.status = 'active'
      ORDER BY is_host DESC, display_name, user_id`,
    [sessionId],
  );
  return rows;
}

// ---------------------------------------------------------------- guests

export async function listGuests(
  tx: Sql,
  sessionId: string,
): Promise<GuestRow[]> {
  const { rows } = await tx.query<GuestRow>(
    `SELECT g.id, g.display_name,
            EXISTS (SELECT 1 FROM game_side_members m WHERE m.guest_id = g.id) AS in_use
       FROM session_guests g
      WHERE g.session_id = $1
      ORDER BY g.created_at, g.id`,
    [sessionId],
  );
  return rows;
}

export async function countGuests(tx: Sql, sessionId: string) {
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM session_guests WHERE session_id = $1`,
    [sessionId],
  );
  return rows[0]?.n ?? 0;
}

export async function insertGuest(
  tx: Sql,
  sessionId: string,
  displayName: string,
  userId: string,
  now: Date,
): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO session_guests (session_id, display_name, created_by, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $4) RETURNING id`,
    [sessionId, displayName, userId, now],
  );
  return (rows[0] as { id: string }).id;
}

/** Locks a guest of the session; null when it does not belong to it. */
export async function lockGuest(
  tx: Sql,
  sessionId: string,
  guestId: string,
): Promise<{ id: string } | null> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM session_guests WHERE id = $1 AND session_id = $2 FOR UPDATE`,
    [guestId, sessionId],
  );
  return rows[0] ?? null;
}

export async function renameGuest(
  tx: Sql,
  guestId: string,
  displayName: string,
  now: Date,
) {
  await tx.query(
    `UPDATE session_guests SET display_name = $2, updated_at = $3 WHERE id = $1`,
    [guestId, displayName, now],
  );
}

export async function guestInUse(tx: Sql, guestId: string) {
  const { rows } = await tx.query(
    `SELECT 1 FROM game_side_members WHERE guest_id = $1 LIMIT 1`,
    [guestId],
  );
  return rows.length > 0;
}

export async function deleteGuest(tx: Sql, guestId: string) {
  await tx.query(`DELETE FROM session_guests WHERE id = $1`, [guestId]);
}

export async function sessionGuestIds(
  tx: Sql,
  sessionId: string,
): Promise<Set<string>> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM session_guests WHERE session_id = $1`,
    [sessionId],
  );
  return new Set(rows.map((r) => r.id));
}

// ----------------------------------------------------------------- games

const GAME_COLUMNS = `id, session_id, number, status, starting_life,
  commander_damage, adjusted, version, creation_key, creation_digest,
  started_at, finished_at`;

export async function findGameByKey(
  tx: Sql,
  sessionId: string,
  key: string,
): Promise<GameRow | null> {
  const { rows } = await tx.query<GameRow>(
    `SELECT ${GAME_COLUMNS} FROM session_games WHERE session_id = $1 AND creation_key = $2`,
    [sessionId, key],
  );
  return rows[0] ?? null;
}

export async function countGames(tx: Sql, sessionId: string) {
  const { rows } = await tx.query<{ n: number; last: number }>(
    `SELECT count(*)::int AS n, COALESCE(max(number), 0)::int AS last
       FROM session_games WHERE session_id = $1`,
    [sessionId],
  );
  return rows[0] ?? { n: 0, last: 0 };
}

export async function insertGame(
  tx: Sql,
  values: {
    sessionId: string;
    number: number;
    startingLife: number;
    commanderDamage: boolean;
    userId: string;
    key: string;
    digest: string;
    now: Date;
  },
): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO session_games (session_id, number, starting_life,
       commander_damage, created_by, creation_key, creation_digest,
       started_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8) RETURNING id`,
    [
      values.sessionId,
      values.number,
      values.startingLife,
      values.commanderDamage,
      values.userId,
      values.key,
      values.digest,
      values.now,
    ],
  );
  return (rows[0] as { id: string }).id;
}

export async function insertSide(
  tx: Sql,
  gameId: string,
  position: number,
  label: string | null,
  life: number,
): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO game_sides (game_id, position, label, life)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [gameId, position, label, life],
  );
  return (rows[0] as { id: string }).id;
}

export async function insertMember(
  tx: Sql,
  member: {
    gameId: string;
    sideId: string;
    position: number;
    userId: string | null;
    guestId: string | null;
    displayName: string | null;
  },
) {
  await tx.query(
    `INSERT INTO game_side_members (game_id, side_id, position, user_id, guest_id, display_name)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      member.gameId,
      member.sideId,
      member.position,
      member.userId,
      member.guestId,
      member.displayName,
    ],
  );
}

/** Game row lock; null when the game is not in this session. */
export async function lockGame(
  tx: Sql,
  sessionId: string,
  gameId: string,
): Promise<GameRow | null> {
  const { rows } = await tx.query<GameRow>(
    `SELECT ${GAME_COLUMNS} FROM session_games
      WHERE id = $1 AND session_id = $2 FOR UPDATE`,
    [gameId, sessionId],
  );
  return rows[0] ?? null;
}

export interface GameRecords {
  games: GameRow[];
  sides: SideRow[];
  members: MemberRow[];
  damage: DamageRow[];
}

/** Games of a session (or one game), with guests' current names. */
export async function loadGames(
  tx: Sql,
  sessionId: string,
  gameId?: string,
): Promise<GameRecords> {
  const filter = gameId ? 'AND g.id = $2' : '';
  const params = gameId ? [sessionId, gameId] : [sessionId];
  const games = await tx.query<GameRow>(
    `SELECT ${GAME_COLUMNS} FROM session_games g
      WHERE g.session_id = $1 ${filter} ORDER BY g.number`,
    params,
  );
  const sides = await tx.query<SideRow>(
    `SELECT s.id, s.game_id, s.position, s.label, s.life, s.poison, s.placement
       FROM game_sides s JOIN session_games g ON g.id = s.game_id
      WHERE g.session_id = $1 ${filter} ORDER BY s.game_id, s.position`,
    params,
  );
  const members = await tx.query<MemberRow>(
    `SELECT m.id, m.game_id, m.side_id, m.position, m.user_id, m.guest_id,
            COALESCE(q.display_name, m.display_name) AS display_name
       FROM game_side_members m
       JOIN session_games g ON g.id = m.game_id
       LEFT JOIN session_guests q ON q.id = m.guest_id
      WHERE g.session_id = $1 ${filter} ORDER BY m.side_id, m.position`,
    params,
  );
  const damage = await tx.query<DamageRow>(
    `SELECT d.game_id, d.source_member_id, d.target_side_id, d.amount
       FROM game_commander_damage d JOIN session_games g ON g.id = d.game_id
      WHERE g.session_id = $1 ${filter}`,
    params,
  );
  return {
    games: games.rows,
    sides: sides.rows,
    members: members.rows,
    damage: damage.rows,
  };
}

/** Records the batch; false when this operation was already applied. */
export async function recordAdjustment(
  tx: Sql,
  gameId: string,
  operationId: string,
  userId: string,
  now: Date,
): Promise<boolean> {
  const { rows } = await tx.query(
    `INSERT INTO game_adjustments (game_id, operation_id, actor_id, applied_at)
     VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING 1`,
    [gameId, operationId, userId, now],
  );
  return rows.length > 0;
}

export async function writeSideCounters(
  tx: Sql,
  sideId: string,
  life: number,
  poison: number,
) {
  await tx.query(`UPDATE game_sides SET life = $2, poison = $3 WHERE id = $1`, [
    sideId,
    life,
    poison,
  ]);
}

export async function writeDamage(tx: Sql, damage: DamageRow) {
  await tx.query(
    `INSERT INTO game_commander_damage (game_id, source_member_id, target_side_id, amount)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (source_member_id, target_side_id) DO UPDATE SET amount = EXCLUDED.amount`,
    [
      damage.game_id,
      damage.source_member_id,
      damage.target_side_id,
      damage.amount,
    ],
  );
}

export async function writePlacements(
  tx: Sql,
  gameId: string,
  placements: readonly { sideId: string; placement: number }[] | null,
) {
  await tx.query(`UPDATE game_sides SET placement = NULL WHERE game_id = $1`, [
    gameId,
  ]);
  for (const p of placements ?? [])
    await tx.query(
      `UPDATE game_sides SET placement = $3 WHERE id = $2 AND game_id = $1`,
      [gameId, p.sideId, p.placement],
    );
}

export async function resetLife(tx: Sql, gameId: string, life: number) {
  await tx.query(`UPDATE game_sides SET life = $2 WHERE game_id = $1`, [
    gameId,
    life,
  ]);
}

export async function updateGame(
  tx: Sql,
  gameId: string,
  values: {
    status?: GameStatus;
    startingLife?: number;
    adjusted?: boolean;
    finishedAt?: Date | null;
  },
  now: Date,
) {
  await tx.query(
    `UPDATE session_games SET
        status = COALESCE($2, status),
        starting_life = COALESCE($3, starting_life),
        adjusted = COALESCE($4, adjusted),
        finished_at = CASE WHEN $5::boolean THEN $6::timestamptz ELSE finished_at END,
        version = version + 1,
        updated_at = $7
      WHERE id = $1`,
    [
      gameId,
      values.status ?? null,
      values.startingLife ?? null,
      values.adjusted ?? null,
      values.finishedAt !== undefined,
      values.finishedAt ?? null,
      now,
    ],
  );
}
