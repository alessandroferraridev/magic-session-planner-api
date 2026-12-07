import { describe, expect, it } from '@jest/globals';
import { FORMAT_CATALOGUE } from '../formats/catalogue/catalogue.js';
import type { FormatSelection } from '../formats/selection/format-selection.js';
import {
  canChange,
  checkPlacements,
  gameDefaults,
  summarize,
  winnerPlacements,
  type SummaryInput,
} from './scoreboard-rules.js';

const selection = (
  formatCode: string,
  profileCode: string,
  extra: Partial<FormatSelection> = {},
) =>
  ({
    formatCode,
    profileCode,
    formatRevision: FORMAT_CATALOGUE.revision,
    schemaVersion: 1,
    medium: 'paper',
    playIntent: 'casual',
    gamePlan: { mode: 'single-game', structure: 'free-for-all' },
    settings: {},
    logistics: {},
    ...extra,
  }) as FormatSelection;

const profileOf = (code: string) => {
  const def = FORMAT_CATALOGUE.definitions.find((d) => d.code === code);
  if (!def?.profiles[0]) throw new Error(`missing ${code}`);
  return def.profiles[0].code;
};

describe('game defaults', () => {
  it('uses 40 life and commander damage for commander profiles', () => {
    expect(
      gameDefaults(
        FORMAT_CATALOGUE,
        selection('commander', 'commander-multiplayer'),
      ),
    ).toEqual({ startingLife: 40, commanderDamage: true, teamSize: null });
  });

  it('uses the profile starting life when the catalogue declares it', () => {
    expect(
      gameDefaults(
        FORMAT_CATALOGUE,
        selection('pauper-commander', profileOf('pauper-commander')),
      ),
    ).toEqual({ startingLife: 30, commanderDamage: true, teamSize: null });
  });

  it('uses 20 life without a commander', () => {
    expect(
      gameDefaults(FORMAT_CATALOGUE, selection('modern', profileOf('modern'))),
    ).toEqual({ startingLife: 20, commanderDamage: false, teamSize: null });
  });

  it('starts shared-life teams of two at 30', () => {
    expect(
      gameDefaults(
        FORMAT_CATALOGUE,
        selection('standard', profileOf('standard'), {
          modifiers: [
            {
              formatCode: 'two-headed-giant',
              profileCode: profileOf('two-headed-giant'),
            },
          ],
        }),
      ),
    ).toEqual({ startingLife: 30, commanderDamage: false, teamSize: 2 });
  });

  it('falls back to 20 for unknown references', () => {
    expect(
      gameDefaults(FORMAT_CATALOGUE, selection('nope', 'nope')).startingLife,
    ).toBe(20);
  });
});

describe('change window', () => {
  const end = new Date('2026-12-10T22:00:00Z');
  const at = (iso: string) => new Date(iso);
  it('is open for published and completed sessions until end + 24h', () => {
    expect(
      canChange(
        { lifecycle: 'published', ends_at: end },
        at('2026-12-09T00:00:00Z'),
      ),
    ).toBe(true);
    expect(
      canChange(
        { lifecycle: 'completed', ends_at: end },
        at('2026-12-11T21:59:59Z'),
      ),
    ).toBe(true);
    expect(
      canChange(
        { lifecycle: 'completed', ends_at: end },
        at('2026-12-11T22:00:00Z'),
      ),
    ).toBe(false);
  });
  it('is closed for drafts and cancelled sessions', () => {
    const now = at('2026-12-09T00:00:00Z');
    expect(canChange({ lifecycle: 'draft', ends_at: end }, now)).toBe(false);
    expect(canChange({ lifecycle: 'cancelled', ends_at: end }, now)).toBe(
      false,
    );
  });
});

describe('placements', () => {
  const sides = ['a', 'b', 'c'];
  it('accepts ties and a winner', () => {
    expect(
      checkPlacements(sides, [
        { sideId: 'a', placement: 1 },
        { sideId: 'b', placement: 2 },
        { sideId: 'c', placement: 2 },
      ]),
    ).toBeNull();
    expect(checkPlacements(sides, winnerPlacements(sides, 'b'))).toBeNull();
    expect(winnerPlacements(sides, 'b')).toEqual([
      { sideId: 'a', placement: 2 },
      { sideId: 'b', placement: 1 },
      { sideId: 'c', placement: 2 },
    ]);
  });
  it('rejects missing, repeated or foreign sides', () => {
    expect(checkPlacements(sides, [{ sideId: 'a', placement: 1 }])).toBe(
      'sides',
    );
    expect(
      checkPlacements(sides, [
        { sideId: 'a', placement: 1 },
        { sideId: 'a', placement: 2 },
        { sideId: 'b', placement: 3 },
      ]),
    ).toBe('sides');
    expect(
      checkPlacements(sides, [
        { sideId: 'a', placement: 1 },
        { sideId: 'b', placement: 2 },
        { sideId: 'x', placement: 3 },
      ]),
    ).toBe('sides');
  });
  it('rejects out-of-range placements and results without a winner', () => {
    expect(
      checkPlacements(sides, [
        { sideId: 'a', placement: 1 },
        { sideId: 'b', placement: 4 },
        { sideId: 'c', placement: 2 },
      ]),
    ).toBe('range');
    expect(
      checkPlacements(sides, [
        { sideId: 'a', placement: 2 },
        { sideId: 'b', placement: 2 },
        { sideId: 'c', placement: 3 },
      ]),
    ).toBe('winner');
  });
});

describe('session summary', () => {
  const member = (
    id: string,
    extra: Partial<SummaryInput['sides'][number]['members'][number]> = {},
  ) => ({
    id: `m-${id}`,
    userId: id,
    guestId: null,
    displayName: id.toUpperCase(),
    ...extra,
  });
  it('counts finished games only, team wins for every member and draws as wins', () => {
    const games: SummaryInput[] = [
      {
        status: 'finished',
        sides: [
          { placement: 1, members: [member('ann'), member('bob')] },
          { placement: 2, members: [member('cat')] },
        ],
      },
      {
        status: 'finished',
        sides: [
          { placement: 1, members: [member('cat')] },
          { placement: 1, members: [member('ann')] },
        ],
      },
      {
        status: 'void',
        sides: [{ placement: null, members: [member('bob')] }],
      },
      {
        status: 'in_progress',
        sides: [{ placement: null, members: [member('bob')] }],
      },
      {
        status: 'finished',
        sides: [
          {
            placement: 2,
            members: [
              member('x', {
                userId: null,
                guestId: 'g1',
                displayName: 'Guest',
              }),
            ],
          },
          {
            placement: 1,
            members: [member('y', { userId: null, displayName: null })],
          },
        ],
      },
    ];
    expect(summarize(games)).toEqual([
      {
        userId: 'ann',
        guestId: null,
        displayName: 'ANN',
        played: 2,
        wins: 2,
        averagePlacement: 1,
      },
      {
        userId: 'bob',
        guestId: null,
        displayName: 'BOB',
        played: 1,
        wins: 1,
        averagePlacement: 1,
      },
      {
        userId: null,
        guestId: null,
        displayName: null,
        played: 1,
        wins: 1,
        averagePlacement: 1,
      },
      {
        userId: 'cat',
        guestId: null,
        displayName: 'CAT',
        played: 2,
        wins: 1,
        averagePlacement: 1.5,
      },
      {
        userId: null,
        guestId: 'g1',
        displayName: 'Guest',
        played: 1,
        wins: 0,
        averagePlacement: 2,
      },
    ]);
  });
});
