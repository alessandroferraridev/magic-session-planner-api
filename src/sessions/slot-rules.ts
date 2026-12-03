import type { Slot, SlotUse } from './participation-store.js';
import type { GroupRow } from './sessions-store.js';

/**
 * Structural slot rules (data-and-api.md "Format configuration and
 * assignments"): at most one slot per player, no overfilled group or team and
 * no role beyond its per-game count. Pure, so it is unit-tested directly.
 */
export type SlotCheck =
  | { ok: true; group: GroupRow; slot: Slot }
  | { ok: false; field: 'groupIndex' | 'teamIndex' | 'role'; reason: string };

export function checkSlot(
  groups: GroupRow[],
  used: SlotUse[],
  participationId: string,
  wanted: Slot,
): SlotCheck {
  const group = groups.find((g) => g.group_index === wanted.groupIndex);
  if (!group) return { ok: false, field: 'groupIndex', reason: 'unknown' };
  const others = used.filter(
    (u) =>
      u.group_index === group.group_index &&
      u.participation_id !== participationId,
  );
  if (others.length >= group.size)
    return { ok: false, field: 'groupIndex', reason: 'full' };

  let teamIndex: number | null = null;
  if (wanted.teamIndex !== null) {
    const team = group.teams.find((t) => t.index === wanted.teamIndex);
    if (!team) return { ok: false, field: 'teamIndex', reason: 'unknown' };
    if (others.filter((u) => u.team_index === team.index).length >= team.size)
      return { ok: false, field: 'teamIndex', reason: 'full' };
    teamIndex = team.index;
  }

  let role: string | null = null;
  if (wanted.role !== null) {
    const wantedRole = wanted.role.toLowerCase();
    const spec = group.roles.find((r) => r.role.toLowerCase() === wantedRole);
    if (!spec) return { ok: false, field: 'role', reason: 'unknown' };
    const taken = others.filter(
      (u) => u.role?.toLowerCase() === wantedRole,
    ).length;
    if (taken >= spec.perGame)
      return { ok: false, field: 'role', reason: 'full' };
    role = spec.role;
  }
  return {
    ok: true,
    group,
    slot: { groupIndex: group.group_index, teamIndex, role },
  };
}

/**
 * Default placement on approval: the player's preference when it fits,
 * otherwise the first group (and team) with room. null = no free slot; the
 * player stays approved and unassigned (readiness "needs-assignments").
 */
export function defaultSlot(
  groups: GroupRow[],
  used: SlotUse[],
  participationId: string,
  preferred: Partial<Slot> | null,
): Extract<SlotCheck, { ok: true }> | null {
  if (preferred?.groupIndex) {
    const fit = checkSlot(groups, used, participationId, {
      groupIndex: preferred.groupIndex,
      teamIndex: preferred.teamIndex ?? null,
      role: preferred.role ?? null,
    });
    if (fit.ok) return fit;
  }
  for (const group of groups) {
    const teams =
      group.teams.length > 0 ? group.teams.map((t) => t.index) : [null];
    for (const teamIndex of teams) {
      const fit = checkSlot(groups, used, participationId, {
        groupIndex: group.group_index,
        teamIndex,
        role: null,
      });
      if (fit.ok) return fit;
    }
  }
  return null;
}
