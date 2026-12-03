import { describe, expect, it } from '@jest/globals';
import type { SlotUse } from './participation-store.js';
import type { GroupRow } from './sessions-store.js';
import { checkSlot, defaultSlot } from './slot-rules.js';

const pod = (index: number, size: number, extra: Partial<GroupRow> = {}) =>
  ({
    id: `g${index}`,
    group_index: index,
    size,
    teams: [],
    roles: [],
    ...extra,
  }) as GroupRow;

const use = (
  id: string,
  group: number,
  team: number | null = null,
  role: string | null = null,
): SlotUse => ({
  participation_id: id,
  group_index: group,
  team_index: team,
  role,
});

describe('checkSlot', () => {
  it('rejects unknown groups and full groups, ignoring the player itself', () => {
    const groups = [pod(1, 2)];
    expect(
      checkSlot(groups, [], 'p', {
        groupIndex: 2,
        teamIndex: null,
        role: null,
      }),
    ).toEqual({ ok: false, field: 'groupIndex', reason: 'unknown' });
    const full = [use('a', 1), use('b', 1)];
    expect(
      checkSlot(groups, full, 'p', {
        groupIndex: 1,
        teamIndex: null,
        role: null,
      }),
    ).toEqual({ ok: false, field: 'groupIndex', reason: 'full' });
    // Moving a player already in the group does not count against itself.
    expect(
      checkSlot(groups, full, 'a', {
        groupIndex: 1,
        teamIndex: null,
        role: null,
      }).ok,
    ).toBe(true);
  });

  it('enforces team sizes and per-game role counts, case-insensitively', () => {
    const groups = [
      pod(1, 4, {
        teams: [
          { index: 1, size: 2 },
          { index: 2, size: 2 },
        ],
        roles: [{ role: 'Monarch', perGame: 1 }],
      }),
    ];
    const used = [use('a', 1, 1, 'Monarch'), use('b', 1, 1)];
    expect(
      checkSlot(groups, used, 'p', { groupIndex: 1, teamIndex: 1, role: null }),
    ).toEqual({ ok: false, field: 'teamIndex', reason: 'full' });
    expect(
      checkSlot(groups, used, 'p', { groupIndex: 1, teamIndex: 3, role: null }),
    ).toEqual({ ok: false, field: 'teamIndex', reason: 'unknown' });
    expect(
      checkSlot(groups, used, 'p', {
        groupIndex: 1,
        teamIndex: 2,
        role: 'monarch',
      }),
    ).toEqual({ ok: false, field: 'role', reason: 'full' });
    expect(
      checkSlot(groups, used, 'p', {
        groupIndex: 1,
        teamIndex: 2,
        role: 'Spy',
      }),
    ).toEqual({ ok: false, field: 'role', reason: 'unknown' });
    expect(
      checkSlot(groups, [], 'p', {
        groupIndex: 1,
        teamIndex: 2,
        role: 'monarch',
      }),
    ).toMatchObject({
      ok: true,
      slot: { groupIndex: 1, teamIndex: 2, role: 'Monarch' },
    });
  });
});

describe('defaultSlot', () => {
  it('uses the preference when it fits, otherwise the first free group and team', () => {
    const groups = [
      pod(1, 2, {
        teams: [
          { index: 1, size: 1 },
          { index: 2, size: 1 },
        ],
      }),
      pod(2, 2),
    ];
    expect(defaultSlot(groups, [], 'p', { groupIndex: 2 })?.slot).toEqual({
      groupIndex: 2,
      teamIndex: null,
      role: null,
    });
    expect(defaultSlot(groups, [use('a', 1, 1)], 'p', null)?.slot).toEqual({
      groupIndex: 1,
      teamIndex: 2,
      role: null,
    });
    // Preference full: fall back to the first free slot.
    expect(
      defaultSlot(groups, [use('a', 2), use('b', 2)], 'p', { groupIndex: 2 })
        ?.slot,
    ).toEqual({ groupIndex: 1, teamIndex: 1, role: null });
  });

  it('returns null when every slot is taken', () => {
    expect(defaultSlot([pod(1, 1)], [use('a', 1)], 'p', null)).toBeNull();
  });
});
