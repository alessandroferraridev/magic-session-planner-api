import { describe, expect, it } from '@jest/globals';
import { FORMAT_CATALOGUE } from './catalogue.js';
import {
  checkSelection,
  normalizeSearchText,
  resolveFormatName,
  validateCatalogue,
  type FormatSelectionInput,
} from './catalogue-rules.js';
import { buildClientMetadata } from './client-metadata.js';
import type { FormatCatalogue, FormatDefinition } from './types.js';

const catalogue = FORMAT_CATALOGUE;
const find = (code: string): FormatDefinition => {
  const d = catalogue.definitions.find((x) => x.code === code);
  if (!d) throw new Error(`missing ${code}`);
  return d;
};

describe('format catalogue contract', () => {
  it('passes structural validation', () => {
    expect(validateCatalogue(catalogue)).toEqual([]);
  });

  it('covers every documented catalogue entry (formats.md tables)', () => {
    const documented = [
      // constructed
      'standard',
      'pioneer',
      'modern',
      'legacy',
      'vintage',
      'pauper',
      'commander',
      'standard-brawl',
      'oathbreaker',
      'freeform',
      // limited
      'booster-draft',
      'pick-two-draft',
      'sealed-deck',
      'commander-draft',
      'commander-box-league',
      'commander-sealed',
      'conspiracy-draft',
      'team-booster-draft',
      'team-sealed',
      'cube-draft',
      'cube-sealed',
      'winston-draft',
      'winchester-draft',
      'grid-draft',
      'rochester-draft',
      'solomon-draft',
      'rotisserie-draft',
      'chaos-draft',
      'jumpstart',
      'pack-wars',
      // multiplayer
      'two-headed-giant',
      'planechase',
      'archenemy',
      'archenemy-commander',
      'supervillain-rumble',
      'vanguard',
      'emperor',
      'grand-melee',
      'star',
      'cooperative-custom',
      'shared-library-custom',
      // community and historical
      'duel-commander',
      'pauper-commander',
      'canadian-highlander',
      'premodern',
      'middle-school',
      'old-school',
      'australian-highlander',
      'european-highlander',
      'peasant',
      'artisan',
      'singleton',
      'historical-constructed',
      'custom',
      // digital at a physical gathering
      'alchemy',
      'historic',
      'timeless',
      'arena-brawl',
      'arena-competitive-brawl',
      'mtgo-commander-1v1',
      'momir-basic',
      'digital-custom',
    ];
    expect(catalogue.definitions.map((d) => d.code).sort()).toEqual(
      [...documented].sort(),
    );
  });

  it('maps all 26 official hub labels to canonical entries', () => {
    expect(catalogue.officialHub).toHaveLength(26);
    const codes = new Set(catalogue.definitions.map((d) => d.code));
    for (const hub of catalogue.officialHub) {
      expect(hub.codes.length).toBeGreaterThan(0);
      for (const code of hub.codes) expect(codes.has(code)).toBe(true);
    }
    expect(
      catalogue.officialHub.find((h) => h.label === 'Commander 1v1')?.codes,
    ).toEqual(['mtgo-commander-1v1']);
  });

  it('keeps host-declared and regional templates free of guessed rules', () => {
    for (const code of [
      'australian-highlander',
      'european-highlander',
      'old-school',
      'custom',
    ]) {
      const [profile] = find(code).profiles;
      expect(profile?.reviewStatus).toBe('host-declared');
      expect(profile?.guidance).toEqual({});
      expect(profile?.hostFields).toContain('rules-authority');
    }
    // Canadian Highlander rules must not leak into the Australian template.
    expect(find('canadian-highlander').profiles[0]?.guidance.pointsBudget).toBe(
      10,
    );
    expect(
      find('australian-highlander').profiles[0]?.guidance.pointsBudget,
    ).toBeUndefined();
  });

  it('distinguishes look-alike formats instead of sharing one profile', () => {
    expect(find('standard-brawl').profiles[0]?.guidance.deckSizeExact).toBe(60);
    expect(find('arena-brawl').profiles[0]?.guidance).toMatchObject({
      deckSizeExact: 100,
      startingLife: 25,
    });
    expect(find('duel-commander').profiles[0]?.guidance.startingLife).toBe(20);
    expect(find('pauper-commander').profiles[0]?.guidance.startingLife).toBe(
      30,
    );
    expect(find('oathbreaker').profiles[0]?.guidance).toMatchObject({
      deckSizeExact: 60,
      startingLife: 20,
    });
  });

  it('records the announced Alchemy review and keeps digital formats device-only', () => {
    expect(find('alchemy').scheduledReview?.date).toBe('2027-02-02');
    for (const d of catalogue.definitions.filter((x) =>
      x.families.includes('digital'),
    )) {
      for (const p of d.profiles) {
        expect(p.media).toEqual(['device-play']);
        expect(p.clients?.length).toBeGreaterThan(0);
      }
    }
  });

  it('allows one-seat layouts only for cooperative and custom templates', () => {
    const solo = catalogue.definitions
      .filter((d) => d.profiles.some((p) => p.layout.allowsSolo))
      .map((d) => d.code)
      .sort();
    expect(solo).toEqual(['cooperative-custom', 'custom', 'freeform'].sort());
  });

  it('fixes structural team layouts from the specification', () => {
    expect(find('two-headed-giant').profiles[0]?.layout).toMatchObject({
      playersPerGame: 4,
      teamSize: 2,
    });
    expect(find('emperor').profiles[0]?.layout).toMatchObject({
      playersPerGame: 6,
      teamSize: 3,
    });
    expect(find('team-booster-draft').profiles[0]?.layout.teamSize).toBe(3);
  });
});

describe('validateCatalogue rejects broken data', () => {
  const broken = (
    mutate: (c: {
      -readonly [K in keyof FormatCatalogue]: FormatCatalogue[K];
    }) => void,
  ) => {
    const copy = structuredClone(catalogue) as {
      -readonly [K in keyof FormatCatalogue]: FormatCatalogue[K];
    };
    mutate(copy);
    return validateCatalogue(copy);
  };

  it('reports duplicate codes, unknown alias targets and missing hub entries', () => {
    const problems = broken((c) => {
      c.definitions = [...c.definitions, c.definitions[0] as FormatDefinition];
      c.aliases = [...c.aliases, { alias: 'Ghost', targets: ['nope'] }];
      c.officialHub = c.officialHub.slice(1);
    });
    expect(problems).toEqual(
      expect.arrayContaining([
        'definition standard: duplicate code',
        'alias "Ghost": unknown target nope',
        'official hub must list 26 labels, found 25',
      ]),
    );
  });

  it('rejects guessed guidance on host-declared profiles and unverified checks', () => {
    const problems = broken((c) => {
      c.definitions = c.definitions.map((d) =>
        d.code === 'australian-highlander'
          ? {
              ...d,
              profiles: d.profiles.map((p) => ({
                ...p,
                guidance: { pointsBudget: 10 },
              })),
            }
          : d.code === 'modern'
            ? {
                ...d,
                profiles: d.profiles.map((p) => ({
                  ...p,
                  checkedAt: '2026-11-27',
                })),
              }
            : d,
      );
    });
    expect(problems).toEqual(
      expect.arrayContaining([
        'profile australian-highlander-host-declared: host-declared profile must not guess deck/life/points guidance',
        'profile modern-constructed: checkedAt set on an unverified profile',
      ]),
    );
  });

  it('rejects digital formats on paper and invalid revisions', () => {
    const problems = broken((c) => {
      c.revision = 'latest';
      c.definitions = c.definitions.map((d) =>
        d.code === 'historic'
          ? {
              ...d,
              profiles: d.profiles.map((p) => ({
                ...p,
                media: ['paper', 'device-play'] as const,
              })),
            }
          : d,
      );
    });
    expect(problems).toEqual(
      expect.arrayContaining([
        'revision "latest" must look like YYYY-MM-DD.N',
        'profile historic-arena: digital format offered on paper',
      ]),
    );
  });
});

describe('format name resolution', () => {
  it('normalizes case, width, diacritics and punctuation', () => {
    expect(normalizeSearchText('  Ｃｏｍｍａｎｄｅｒ ')).toBe('commander');
    expect(normalizeSearchText('Imperatóre')).toBe('imperatore');
    expect(normalizeSearchText('Two-Headed  Giant')).toBe('two headed giant');
  });

  it.each([
    ['EDH', 'commander'],
    ['edh', 'commander'],
    ['Historic Brawl', 'arena-brawl'],
    ['PDH', 'pauper-commander'],
    ['2hg', 'two-headed-giant'],
    ['Gigante a Due Teste (2HG)', 'two-headed-giant'],
    ['Pauper', 'pauper'],
  ])('resolves %s directly to %s', (query, code) => {
    expect(resolveFormatName(catalogue, query)).toMatchObject({
      kind: 'exact',
      code,
    });
  });

  it('maps cEDH to Commander with competitive intent, never Duel Commander', () => {
    expect(resolveFormatName(catalogue, 'cEDH')).toMatchObject({
      kind: 'exact',
      code: 'commander',
      suggestedIntent: 'competitive',
    });
  });

  it('keeps Explorer as a dated alias of Pioneer', () => {
    const result = resolveFormatName(catalogue, 'Explorer');
    expect(result).toMatchObject({ kind: 'exact', code: 'pioneer' });
    expect(result.kind === 'exact' && result.note).toMatch(
      /former Arena name/i,
    );
  });

  it.each([
    ['Brawl', ['standard-brawl', 'arena-brawl', 'arena-competitive-brawl']],
    [
      'Highlander',
      ['canadian-highlander', 'australian-highlander', 'european-highlander'],
    ],
    ['Commander 1v1', ['duel-commander', 'mtgo-commander-1v1', 'custom']],
  ])('asks for an explicit choice for %s', (query, codes) => {
    expect(resolveFormatName(catalogue, query)).toEqual({
      kind: 'choice',
      codes,
    });
  });

  it('returns none for unknown or empty names', () => {
    expect(resolveFormatName(catalogue, 'Calvinball')).toEqual({
      kind: 'none',
    });
    expect(resolveFormatName(catalogue, '  !! ')).toEqual({ kind: 'none' });
  });
});

describe('formats.md example session fragments', () => {
  const examples: Record<string, FormatSelectionInput> = {
    'Commander pod': {
      formatCode: 'commander',
      formatRevision: '2026-11-27.1',
      profileCode: 'commander-multiplayer',
      schemaVersion: 1,
      medium: 'paper',
      playIntent: 'casual',
      gamePlan: {
        mode: 'single-game',
        structure: 'free-for-all',
        playersPerGame: 4,
      },
    },
    'Team Sealed gathering': {
      formatCode: 'team-sealed',
      formatRevision: '2026-11-27.1',
      profileCode: 'three-player-team-sealed',
      schemaVersion: 1,
      medium: 'paper',
      playIntent: 'casual',
      gamePlan: { mode: 'team-match', structure: 'teams', teamSize: 3 },
    },
    'Device-play Brawl gathering': {
      formatCode: 'arena-brawl',
      formatRevision: '2026-11-27.1',
      profileCode: 'arena-brawl-100',
      schemaVersion: 1,
      medium: 'device-play',
      playIntent: 'casual',
      gamePlan: { mode: 'duel-rotation', structure: 'duel', playersPerGame: 2 },
    },
  };

  it.each(Object.entries(examples))(
    '%s is compatible with the catalogue',
    (_name, selection) => {
      expect(checkSelection(catalogue, selection)).toEqual([]);
    },
  );

  it('rejects incompatible selections with stable codes', () => {
    const base = examples['Commander pod'] as FormatSelectionInput;
    expect(
      checkSelection(catalogue, { ...base, formatRevision: '2025-01-01.1' }),
    ).toContain('UNKNOWN_FORMAT_REVISION');
    expect(checkSelection(catalogue, { ...base, schemaVersion: 2 })).toContain(
      'UNSUPPORTED_SCHEMA_VERSION',
    );
    expect(
      checkSelection(catalogue, { ...base, formatCode: 'calvinball' }),
    ).toContain('UNKNOWN_FORMAT');
    expect(
      checkSelection(catalogue, { ...base, profileCode: 'arena-brawl-100' }),
    ).toContain('PROFILE_NOT_IN_FORMAT');
    expect(
      checkSelection(catalogue, { ...base, medium: 'device-play' }),
    ).toContain('MEDIUM_NOT_SUPPORTED');
    expect(
      checkSelection(catalogue, {
        ...base,
        gamePlan: { mode: 'team-match', structure: 'teams' },
      }),
    ).toEqual(
      expect.arrayContaining([
        'GAME_MODE_NOT_SUPPORTED',
        'STRUCTURE_NOT_SUPPORTED',
      ]),
    );
    const twoHg: FormatSelectionInput = {
      ...base,
      formatCode: 'two-headed-giant',
      profileCode: 'two-headed-giant-standard',
      gamePlan: {
        mode: 'single-game',
        structure: 'teams',
        playersPerGame: 6,
        teamSize: 3,
      },
    };
    expect(checkSelection(catalogue, twoHg)).toEqual([
      'PLAYERS_PER_GAME_MISMATCH',
      'TEAM_SIZE_MISMATCH',
    ]);
    expect(
      checkSelection(catalogue, {
        ...base,
        playIntent: 'ranked' as unknown as FormatSelectionInput['playIntent'],
      }),
    ).toContain('UNKNOWN_PLAY_INTENT');
  });
});

describe('client metadata snapshot', () => {
  it('is deterministic, complete and free of internal-only fields', () => {
    const a = JSON.stringify(buildClientMetadata(catalogue));
    const b = JSON.stringify(buildClientMetadata(structuredClone(catalogue)));
    expect(a).toBe(b);
    const meta = buildClientMetadata(catalogue);
    expect(meta.revision).toBe(catalogue.revision);
    expect(meta.formats).toHaveLength(catalogue.definitions.length);
    expect(meta.formats.map((f) => f.code)).toEqual(
      meta.formats.map((f) => f.code).sort(),
    );
    // Non-personal data only, small enough to bundle in the app.
    expect(a).not.toMatch(/address|latitude|longitude|email/i);
    expect(a.length).toBeLessThan(120_000);
  });
});
