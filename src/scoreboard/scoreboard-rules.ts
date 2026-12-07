import type { FormatCatalogue } from '../formats/catalogue/types.js';
import type { FormatSelection } from '../formats/selection/format-selection.js';

/** Limits from scoreboard.md. */
export const SCOREBOARD_LIMITS = {
  gamesPerSession: 30,
  guestsPerSession: 20,
  sidesPerGame: 8,
  membersPerGame: 16,
  changesPerBatch: 20,
  maxDelta: 999,
  /** Changes stay open this long after the session end. */
  graceMs: 24 * 60 * 60 * 1000,
} as const;

export const LIFE_RANGE = { min: -999, max: 9999 } as const;
export const COUNTER_RANGE = { min: 0, max: 99 } as const;
export const STARTING_LIFE_RANGE = { min: 1, max: 999 } as const;

/** Shared-life team formats: one side (life total) per team. */
const SHARED_LIFE_FORMATS = new Set(['two-headed-giant']);
const SHARED_LIFE_STARTING_LIFE = 30;

export interface GameDefaults {
  startingLife: number;
  commanderDamage: boolean;
  /** People per side by default; null = one side per person. */
  teamSize: number | null;
}

/**
 * Suggested setup from the session's format snapshot: the profile's
 * starting life, else 40 with a commander and 20 otherwise; shared-life
 * teams of two start at 30. Only a suggestion: games store their own values.
 */
export function gameDefaults(
  catalogue: FormatCatalogue,
  selection: FormatSelection,
): GameDefaults {
  const refs = [
    { formatCode: selection.formatCode, profileCode: selection.profileCode },
    ...(selection.base ? [selection.base] : []),
    ...(selection.modifiers ?? []),
  ];
  const profiles = refs.flatMap((ref) => {
    const definition = catalogue.definitions.find(
      (d) => d.code === ref.formatCode,
    );
    const profile = definition?.profiles.find(
      (p) => p.code === ref.profileCode,
    );
    return profile ? [profile] : [];
  });
  const commanderDamage = profiles.some(
    (p) => p.guidance.commander === 'required',
  );
  if (refs.some((ref) => SHARED_LIFE_FORMATS.has(ref.formatCode)))
    return {
      startingLife: SHARED_LIFE_STARTING_LIFE,
      commanderDamage,
      teamSize: 2,
    };
  const declared = profiles.find((p) => p.guidance.startingLife !== undefined)
    ?.guidance.startingLife;
  return {
    startingLife: declared ?? (commanderDamage ? 40 : 20),
    commanderDamage,
    teamSize: null,
  };
}

export type SessionLifecycle =
  'draft' | 'published' | 'cancelled' | 'completed';

/** Changes: published or completed sessions until the end plus 24 hours. */
export function canChange(
  session: { lifecycle: SessionLifecycle; ends_at: Date },
  now: Date,
): boolean {
  return (
    (session.lifecycle === 'published' || session.lifecycle === 'completed') &&
    now.getTime() < session.ends_at.getTime() + SCOREBOARD_LIMITS.graceMs
  );
}

export const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export type PlacementIssue = 'sides' | 'range' | 'winner';

/**
 * Checks placements for every side of a game: each from 1 to the number of
 * sides, ties allowed, and at least one winner (placement 1).
 */
export function checkPlacements(
  sideIds: readonly string[],
  placements: readonly { sideId: string; placement: number }[],
): PlacementIssue | null {
  const given = new Set(placements.map((p) => p.sideId));
  if (
    given.size !== placements.length ||
    given.size !== sideIds.length ||
    sideIds.some((id) => !given.has(id))
  )
    return 'sides';
  if (
    placements.some(
      (p) =>
        !Number.isInteger(p.placement) ||
        p.placement < 1 ||
        p.placement > sideIds.length,
    )
  )
    return 'range';
  return placements.some((p) => p.placement === 1) ? null : 'winner';
}

/** One winner, everyone else shares placement 2. */
export function winnerPlacements(sideIds: readonly string[], winner: string) {
  return sideIds.map((sideId) => ({
    sideId,
    placement: sideId === winner ? 1 : 2,
  }));
}

export interface SummaryInput {
  status: 'in_progress' | 'finished' | 'void';
  sides: {
    placement: number | null;
    members: {
      id: string;
      userId: string | null;
      guestId: string | null;
      displayName: string | null;
    }[];
  }[];
}

export interface SummaryRow {
  userId: string | null;
  guestId: string | null;
  displayName: string | null;
  played: number;
  wins: number;
  averagePlacement: number;
}

/**
 * Per person over finished games: games played, wins (placement 1, draws
 * included) and average placement. Team results count for every member.
 * Ordered by wins, then average placement, then name.
 */
export function summarize(games: readonly SummaryInput[]): SummaryRow[] {
  const rows = new Map<string, SummaryRow & { total: number }>();
  for (const game of games) {
    if (game.status !== 'finished') continue;
    for (const side of game.sides) {
      if (side.placement === null) continue;
      for (const member of side.members) {
        const key = member.userId
          ? `u:${member.userId}`
          : member.guestId
            ? `g:${member.guestId}`
            : `d:${member.id}`;
        const row = rows.get(key) ?? {
          userId: member.userId,
          guestId: member.guestId,
          displayName: member.displayName,
          played: 0,
          wins: 0,
          averagePlacement: 0,
          total: 0,
        };
        row.played += 1;
        row.total += side.placement;
        if (side.placement === 1) row.wins += 1;
        rows.set(key, row);
      }
    }
  }
  return [...rows.values()]
    .map(({ total, ...row }) => ({
      ...row,
      averagePlacement: Math.round((total / row.played) * 100) / 100,
    }))
    .sort(
      (a, b) =>
        b.wins - a.wins ||
        a.averagePlacement - b.averagePlacement ||
        (a.displayName ?? '￿').localeCompare(b.displayName ?? '￿'),
    );
}
