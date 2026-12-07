import { describe, expect, it } from '@jest/globals';
import { publicTextIssue } from '../../common/validation/public-text-filter.js';
import { FORMAT_CATALOGUE as catalogue } from '../catalogue/catalogue.js';
import type {
  FormatDefinition,
  HostField,
  RulesProfile,
} from '../catalogue/types.js';
import { validateFormatSelection } from './format-selection.js';

const REV = catalogue.revision;

/** formats.md "Example session fragments", verbatim. */
const EXAMPLES = {
  commanderPod: {
    capacity: 4,
    formatSelection: {
      formatCode: 'commander',
      formatRevision: '2026-12-07.1',
      profileCode: 'commander-multiplayer',
      schemaVersion: 1,
      medium: 'paper',
      playIntent: 'casual',
      gamePlan: {
        mode: 'single-game',
        structure: 'free-for-all',
        playersPerGame: 4,
      },
      settings: {
        commander: { bracketRevision: '2026-12-07.1', targetBracket: 2 },
      },
      logistics: { deckSupply: 'bring-own', proxyPolicy: 'by-agreement' },
    },
  },
  teamSealed: {
    capacity: 6,
    formatSelection: {
      formatCode: 'team-sealed',
      formatRevision: '2026-12-07.1',
      profileCode: 'three-player-team-sealed',
      schemaVersion: 1,
      medium: 'paper',
      playIntent: 'casual',
      gamePlan: {
        mode: 'team-match',
        structure: 'teams',
        teamSize: 3,
        teamCount: 2,
        matchesPerTeamPairing: 3,
        matchStructure: 'duel',
      },
      settings: {
        limited: {
          materials: [
            {
              productLabel: 'Declared Play Booster product',
              itemUnit: 'booster',
              quantity: 12,
              allocation: 'per-team',
            },
          ],
          buildMinutes: 45,
        },
      },
      logistics: {
        productSupply: 'host-provided',
        basicLands: 'host-provided',
        poolOwnership: 'keep',
      },
    },
  },
  deviceHistoric: {
    capacity: 4,
    formatSelection: {
      formatCode: 'historic',
      formatRevision: '2026-12-07.1',
      profileCode: 'historic-arena',
      schemaVersion: 1,
      medium: 'device-play',
      playIntent: 'casual',
      gamePlan: { mode: 'duel-rotation', structure: 'duel', playersPerGame: 2 },
      settings: {
        digital: { client: 'arena', availability: 'host-confirmed' },
      },
      logistics: {
        devices: 'bring-own',
        networkAvailable: true,
        powerAvailable: true,
      },
    },
  },
};

const anyBase = catalogue.definitions.find(
  (d) => d.code === 'modern',
) as FormatDefinition;

/** A minimal valid block for each host field (what the app's form collects). */
function settingsFor(fields: readonly HostField[], profile: RulesProfile) {
  const settings: Record<string, unknown> = {};
  const logistics: Record<string, unknown> = {};
  for (const f of fields) {
    switch (f) {
      case 'pool-reference':
        settings.pool = { reference: 'frozen', asOf: '2026-11-27' };
        break;
      case 'proxy-policy':
        logistics.deckSupply = 'bring-own';
        logistics.proxyPolicy = 'none';
        break;
      case 'commander':
        settings.commander = {
          ...(settings.commander as object),
          rulesNote: 'Standard commander rules',
        };
        break;
      case 'bracket':
        settings.commander = {
          ...(settings.commander as object),
          bracketRevision: REV,
          targetBracket: 3,
        };
        break;
      case 'points':
        settings.points = { reference: 'Community points list', budget: 10 };
        break;
      case 'materials':
        settings.limited = {
          materials: [
            {
              productLabel: 'Play Booster',
              itemUnit: 'booster',
              quantity: 3,
              allocation: 'per-player',
            },
          ],
        };
        logistics.productSupply = 'bring-own';
        logistics.basicLands = 'host-provided';
        logistics.poolOwnership = 'keep';
        break;
      case 'cube':
        settings.cube = { label: 'Pauper Cube', returnPolicy: 'return' };
        break;
      case 'shared-pool':
        settings.sharedPool = {
          description: 'One shared library',
          returnPolicy: 'return',
        };
        break;
      case 'roles':
        settings.roles = { planned: [{ role: 'Archenemy', perGame: 1 }] };
        break;
      case 'planar-deck':
        settings.planarDeck = { provider: 'host' };
        break;
      case 'scheme-deck':
        settings.schemeDeck = { provider: 'host' };
        break;
      case 'vanguard':
        settings.vanguard = { provider: 'players' };
        break;
      case 'digital-client': {
        const client = profile.clients?.[0] ?? 'host-declared';
        settings.digital = {
          client,
          ...(client === 'host-declared' ? { clientName: 'Forge' } : {}),
          availability: 'players-check',
        };
        break;
      }
      case 'devices':
        logistics.devices = 'bring-own';
        logistics.networkAvailable = true;
        logistics.powerAvailable = false;
        break;
      case 'rules-authority':
        settings.rules = { authority: 'Local playgroup' };
        break;
      case 'custom-label':
        settings.custom = { label: 'Kitchen-table variant' };
        break;
      case 'historical-cutoff':
        settings.historical = { cutoffDate: '2003-07-01' };
        break;
      case 'layout-notes':
        settings.layoutNotes = 'Pods of four, swap after each game';
        break;
      case 'teams':
      case 'base-format':
        break;
    }
  }
  return { settings, logistics };
}

/** A capacity and game plan compatible with the profile's layout. */
function planFor(profile: RulesProfile) {
  const { layout } = profile;
  const structure = layout.structures[0] as string;
  if (layout.modes.includes('team-match') && structure === 'teams') {
    const teamSize = layout.teamSize ?? 2;
    return {
      capacity: teamSize * 2,
      gamePlan: { mode: 'team-match', structure, teamSize, teamCount: 2 },
    };
  }
  const mode = layout.modes.includes('single-game')
    ? 'single-game'
    : (layout.modes[0] as string);
  if (structure === 'teams') {
    const teamSize = layout.teamSize ?? 2;
    const players = layout.playersPerGame ?? teamSize * 2;
    return {
      capacity: players,
      gamePlan: {
        mode: 'single-game',
        structure,
        teamSize,
        playersPerGame: players,
      },
    };
  }
  if (structure === 'duel')
    return { capacity: 2, gamePlan: { mode, structure } };
  const players = layout.playersPerGame ?? 4;
  return {
    capacity: players,
    gamePlan: { mode, structure, playersPerGame: players },
  };
}

function selectionFor(definition: FormatDefinition, profile: RulesProfile) {
  const fields = new Set(profile.hostFields);
  const base = fields.has('base-format')
    ? (() => {
        const allowed = definition.baseCodes ?? [];
        const d =
          allowed.length > 0
            ? (catalogue.definitions.find(
                (x) => x.code === allowed[0],
              ) as FormatDefinition)
            : anyBase;
        for (const f of (d.profiles[0] as RulesProfile).hostFields)
          fields.add(f);
        return {
          formatCode: d.code,
          profileCode: (d.profiles[0] as RulesProfile).code,
        };
      })()
    : undefined;
  const medium = profile.media[0] as string;
  if (medium === 'device-play') {
    fields.add('digital-client');
    fields.add('devices');
  }
  const { capacity, gamePlan } = planFor(profile);
  return {
    capacity,
    formatSelection: {
      formatCode: definition.code,
      formatRevision: REV,
      profileCode: profile.code,
      schemaVersion: catalogue.schemaVersion,
      medium,
      playIntent: 'casual',
      gamePlan,
      ...(base ? { base } : {}),
      ...settingsFor([...fields], profile),
    },
  };
}

const ALL = catalogue.definitions.flatMap((d) =>
  d.profiles.map((p) => [`${d.code} / ${p.code}`, d, p] as const),
);

describe('formatSelection validation', () => {
  it.each(Object.entries(EXAMPLES))(
    'accepts the formats.md example %s',
    (_n, ex) => {
      const result = validateFormatSelection(
        catalogue,
        ex.formatSelection,
        ex.capacity,
      );
      expect(result).toMatchObject({ ok: true });
    },
  );

  it.each(ALL.filter(([, d]) => d.lifecycle !== 'retired'))(
    'accepts a complete minimal setup for %s',
    (_n, d, p) => {
      const { capacity, formatSelection } = selectionFor(d, p);
      const result = validateFormatSelection(
        catalogue,
        formatSelection,
        capacity,
      );
      if (!result.ok) throw new Error(JSON.stringify(result.errors));
      expect(result.selection.formatRevision).toBe(REV);
      expect(result.plan.groups.length).toBeGreaterThan(0);
    },
  );

  it.each(ALL.filter(([, , p]) => p.hostFields.length > 0))(
    'requires the setup of %s instead of guessing it',
    (_n, d, p) => {
      const { capacity, formatSelection } = selectionFor(d, p);
      const bare = { ...formatSelection, settings: {}, logistics: {} };
      delete (bare as { base?: unknown }).base;
      const result = validateFormatSelection(catalogue, bare, capacity);
      const onlyDefaults = p.hostFields.every((f) =>
        ['pool-reference', 'teams'].includes(f),
      );
      if (onlyDefaults) return;
      expect(result).toMatchObject({ ok: false, kind: 'invalid' });
    },
  );

  it('stores a canonical snapshot with the current pool by default', () => {
    const result = validateFormatSelection(
      catalogue,
      EXAMPLES.commanderPod.formatSelection,
      4,
    );
    if (!result.ok) throw new Error('expected ok');
    expect(result.selection.settings).toEqual({
      pool: { reference: 'current' },
      commander: { bracketRevision: REV, targetBracket: 2 },
    });
    expect(result.summary).toEqual({
      primaryCode: 'commander',
      baseCode: null,
      modifierCodes: [],
      families: ['commander', 'constructed', 'multiplayer'],
      customLabel: null,
    });
    expect(result.plan).toEqual({
      groups: [{ index: 1, size: 4, teams: [], roles: [] }],
    });
  });

  it('plans teams, pods and roles from the game plan', () => {
    const sealed = validateFormatSelection(
      catalogue,
      EXAMPLES.teamSealed.formatSelection,
      6,
    );
    expect(sealed).toMatchObject({
      ok: true,
      plan: {
        groups: [
          {
            size: 6,
            teams: [
              { index: 1, size: 3 },
              { index: 2, size: 3 },
            ],
          },
        ],
      },
    });
    const pods = validateFormatSelection(
      catalogue,
      {
        ...EXAMPLES.commanderPod.formatSelection,
        gamePlan: {
          mode: 'multiple-pods',
          structure: 'free-for-all',
          playersPerGame: 4,
          groupCount: 3,
        },
      },
      12,
    );
    expect(pods).toMatchObject({
      ok: true,
      plan: { groups: [{ size: 4 }, { size: 4 }, { size: 4 }] },
    });
    const archenemy = catalogue.definitions.find(
      (d) => d.code === 'archenemy',
    ) as FormatDefinition;
    const sel = selectionFor(archenemy, archenemy.profiles[0] as RulesProfile);
    const result = validateFormatSelection(
      catalogue,
      sel.formatSelection,
      sel.capacity,
    );
    expect(result).toMatchObject({
      ok: true,
      plan: { groups: [{ roles: [{ role: 'Archenemy', perGame: 1 }] }] },
    });
  });

  it('checks human capacity separately from the per-game structure', () => {
    const base = EXAMPLES.commanderPod.formatSelection;
    const errors = (sel: object, capacity: number) => {
      const r = validateFormatSelection(catalogue, sel, capacity);
      return r.ok ? [] : r.errors;
    };
    expect(errors(base, 5)).toContainEqual({
      field: 'capacity',
      constraints: ['mismatchGamePlan'],
    });
    expect(errors(base, 1)).toContainEqual({
      field: 'capacity',
      constraints: ['soloNotAllowed'],
    });
    expect(
      errors(
        {
          ...base,
          gamePlan: {
            mode: 'multiple-pods',
            structure: 'free-for-all',
            playersPerGame: 4,
          },
        },
        8,
      ),
    ).toContainEqual({
      field: 'formatSelection.gamePlan.groupCount',
      constraints: ['required'],
    });
    const twoHg = {
      ...base,
      formatCode: 'two-headed-giant',
      profileCode: 'two-headed-giant-standard',
      base: { formatCode: 'modern', profileCode: 'modern-constructed' },
      settings: {},
      gamePlan: { mode: 'single-game', structure: 'teams', teamSize: 3 },
    };
    expect(errors(twoHg, 6)).toContainEqual({
      field: 'formatSelection.gamePlan.teamSize',
      constraints: ['mismatch'],
    });
    const team = validateFormatSelection(
      catalogue,
      { ...twoHg, gamePlan: { mode: 'single-game', structure: 'teams' } },
      4,
    );
    expect(team).toMatchObject({
      ok: true,
      plan: { groups: [{ size: 4, teams: [{ size: 2 }, { size: 2 }] }] },
    });
    expect(
      errors(
        {
          ...EXAMPLES.deviceHistoric.formatSelection,
          gamePlan: {
            mode: 'duel-rotation',
            structure: 'duel',
            playersPerGame: 3,
          },
        },
        4,
      ),
    ).toContainEqual({
      field: 'formatSelection.gamePlan.playersPerGame',
      constraints: ['mismatch'],
    });
  });

  it('rejects unknown, foreign and unsupported configuration', () => {
    const base = EXAMPLES.commanderPod.formatSelection;
    const errors = (sel: unknown) => {
      const r = validateFormatSelection(catalogue, sel, 4);
      return r.ok
        ? []
        : r.errors.map((e) => `${e.field}:${e.constraints.join()}`);
    };
    expect(errors({ ...base, extra: 1 })).toContain(
      'formatSelection.extra:unknownField',
    );
    expect(errors({ ...base, settings: { cube: { label: 'x' } } })).toContain(
      'formatSelection.settings.cube:unknownField',
    );
    expect(errors({ ...base, medium: 'device-play' })).toEqual(
      expect.arrayContaining(['formatSelection.medium:notSupported']),
    );
    expect(errors({ ...base, profileCode: 'historic-arena' })).toEqual([
      'formatSelection.profileCode:unknownProfile',
    ]);
    expect(errors({ ...base, playIntent: 'ranked' })).toContain(
      'formatSelection.playIntent:isIn',
    );
    expect(
      errors({
        ...base,
        base: { formatCode: 'modern', profileCode: 'modern-constructed' },
      }),
    ).toContain('formatSelection.base:notAllowed');
    expect(
      errors({
        ...base,
        settings: {
          commander: { bracketRevision: '2025-01-01.1', targetBracket: 2 },
        },
      }),
    ).toContain(
      'formatSelection.settings.commander.bracketRevision:notCurrent',
    );
    expect(
      errors({ ...base, settings: { pool: { reference: 'frozen' } } }),
    ).toContain('formatSelection.settings.pool.asOf:required');
    expect(errors('commander')).toEqual(['formatSelection:object']);
    expect(
      errors({ ...base, settings: { houseRules: 'x'.repeat(9000) } }),
    ).toEqual(['formatSelection:maxSize']);
  });

  it('distinguishes schema and revision changes from field errors', () => {
    const base = EXAMPLES.commanderPod.formatSelection;
    expect(
      validateFormatSelection(catalogue, { ...base, schemaVersion: 2 }, 4),
    ).toMatchObject({
      ok: false,
      kind: 'schema',
    });
    expect(
      validateFormatSelection(
        catalogue,
        { ...base, formatRevision: '2025-01-01.1' },
        4,
      ),
    ).toMatchObject({
      ok: false,
      kind: 'revision',
    });
  });

  it('pins at most four compatible modifiers', () => {
    const base = {
      ...EXAMPLES.commanderPod.formatSelection,
      gamePlan: {
        mode: 'single-game',
        structure: 'free-for-all',
        playersPerGame: 4,
      },
    };
    const planechase = {
      formatCode: 'planechase',
      profileCode: 'planechase-standard',
    };
    const ok = validateFormatSelection(
      catalogue,
      {
        ...base,
        modifiers: [planechase],
        settings: { ...base.settings, planarDeck: { provider: 'host' } },
      },
      4,
    );
    expect(ok).toMatchObject({
      ok: true,
      summary: { modifierCodes: ['planechase'] },
    });
    const missing = validateFormatSelection(
      catalogue,
      { ...base, modifiers: [planechase] },
      4,
    );
    expect(missing).toMatchObject({ ok: false });
    const dup = validateFormatSelection(
      catalogue,
      { ...base, modifiers: [planechase, planechase] },
      4,
    );
    expect(dup.ok ? [] : dup.errors).toContainEqual({
      field: 'formatSelection.modifiers[1]',
      constraints: ['duplicate'],
    });
    const notModifier = validateFormatSelection(
      catalogue,
      {
        ...base,
        modifiers: [
          { formatCode: 'modern', profileCode: 'modern-constructed' },
        ],
      },
      4,
    );
    expect(notModifier.ok ? [] : notModifier.errors).toContainEqual({
      field: 'formatSelection.modifiers[0]',
      constraints: ['notAModifier'],
    });
    const tooMany = validateFormatSelection(
      catalogue,
      { ...base, modifiers: Array(5).fill(planechase) },
      4,
    );
    expect(tooMany.ok ? [] : tooMany.errors).toContainEqual({
      field: 'formatSelection.modifiers',
      constraints: ['maxItems'],
    });
  });

  it('filters public text and reports it as content, not shape', () => {
    const custom = catalogue.definitions.find(
      (d) => d.code === 'custom',
    ) as FormatDefinition;
    const sel = selectionFor(custom, custom.profiles[0] as RulesProfile);
    const bad = {
      ...sel.formatSelection,
      settings: {
        ...sel.formatSelection.settings,
        custom: { label: 'Call 333 123 4567' },
      },
    };
    expect(validateFormatSelection(catalogue, bad, sel.capacity)).toEqual({
      ok: false,
      kind: 'content',
      errors: [
        {
          field: 'formatSelection.settings.custom.label',
          constraints: ['contentNotAllowed'],
        },
      ],
    });
    const result = validateFormatSelection(
      catalogue,
      sel.formatSelection,
      sel.capacity,
    );
    expect(result).toMatchObject({
      ok: true,
      summary: { customLabel: 'Kitchen-table variant' },
    });
  });
});

describe('formatSelection edge cases', () => {
  const errs = (sel: unknown, capacity: number) => {
    const r = validateFormatSelection(catalogue, sel, capacity);
    return r.ok
      ? []
      : r.errors.map((e) => `${e.field}:${e.constraints.join()}`);
  };
  const sealed = EXAMPLES.teamSealed.formatSelection;
  const twoHg = {
    ...EXAMPLES.commanderPod.formatSelection,
    formatCode: 'two-headed-giant',
    profileCode: 'two-headed-giant-standard',
    base: { formatCode: 'modern', profileCode: 'modern-constructed' },
    settings: {},
    gamePlan: { mode: 'single-game', structure: 'teams' },
  };

  it('rejects out-of-range, mistyped and malformed values', () => {
    const material = (patch: object) => ({
      ...sealed,
      settings: {
        limited: {
          materials: [{ ...sealed.settings.limited.materials[0], ...patch }],
        },
      },
    });
    expect(errs(material({ quantity: 0 }), 6)).toContain(
      'formatSelection.settings.limited.materials[0].quantity:range',
    );
    expect(errs(material({ productLabel: 42 }), 6)).toContain(
      'formatSelection.settings.limited.materials[0].productLabel:string',
    );
    expect(errs(material({ productLabel: 'x' }), 6)).toContain(
      'formatSelection.settings.limited.materials[0].productLabel:length',
    );
    expect(
      errs({ ...sealed, settings: { limited: { materials: [] } } }, 6),
    ).toContain('formatSelection.settings.limited.materials:items');
    expect(
      errs(
        {
          ...EXAMPLES.commanderPod.formatSelection,
          settings: { pool: { reference: 'frozen', asOf: '2026-13-45' } },
        },
        4,
      ),
    ).toContain('formatSelection.settings.pool.asOf:date');
    expect(
      errs(
        {
          ...EXAMPLES.deviceHistoric.formatSelection,
          logistics: {
            devices: 'bring-own',
            networkAvailable: 'yes',
            powerAvailable: true,
          },
        },
        4,
      ),
    ).toContain('formatSelection.logistics.networkAvailable:boolean');
  });

  it('rejects incompatible bases and modifiers', () => {
    expect(
      errs(
        {
          ...twoHg,
          base: {
            formatCode: 'planechase',
            profileCode: 'planechase-standard',
          },
        },
        4,
      ),
    ).toContain('formatSelection.base:incompatibleBase');
    expect(errs({ ...twoHg, base: { formatCode: 'modern' } }, 4)).toContain(
      'formatSelection.base.profileCode:required',
    );
    expect(
      errs(
        { ...twoHg, base: { formatCode: 'modern', profileCode: 'nope' } },
        4,
      ),
    ).toContain('formatSelection.base:unknownProfile');
    const rumble = {
      formatCode: 'supervillain-rumble',
      profileCode: 'supervillain-rumble-standard',
    };
    expect(
      errs(
        {
          ...twoHg,
          gamePlan: { mode: 'single-game', structure: 'teams' },
          modifiers: [rumble],
        },
        4,
      ),
    ).toContain('formatSelection.modifiers[0]:incompatibleBase');
  });

  it('plans team pods and roles lists within bounds', () => {
    const pods = validateFormatSelection(
      catalogue,
      {
        ...twoHg,
        gamePlan: {
          mode: 'multiple-pods',
          structure: 'teams',
          playersPerGame: 4,
          groupCount: 2,
        },
      },
      8,
    );
    expect(pods).toMatchObject({
      ok: true,
      plan: {
        groups: [{ size: 4, teams: [{ size: 2 }, { size: 2 }] }, { size: 4 }],
      },
    });
    const archenemy = catalogue.definitions.find(
      (d) => d.code === 'archenemy',
    ) as FormatDefinition;
    const sel = selectionFor(archenemy, archenemy.profiles[0] as RulesProfile);
    expect(
      errs(
        {
          ...sel.formatSelection,
          settings: { ...sel.formatSelection.settings, roles: { planned: [] } },
        },
        sel.capacity,
      ),
    ).toContain('formatSelection.settings.roles.planned:items');
    expect(
      errs(
        {
          ...sel.formatSelection,
          settings: {
            ...sel.formatSelection.settings,
            roles: {
              planned: [
                { role: 'Archenemy', perGame: 1 },
                { role: 'archenemy', perGame: 1 },
              ],
            },
          },
        },
        sel.capacity,
      ),
    ).toContain('formatSelection.settings.roles.planned[1].role:duplicate');
  });
});

describe('formatSelection plan and client rules', () => {
  const errs = (sel: unknown, capacity: number) => {
    const r = validateFormatSelection(catalogue, sel, capacity);
    return r.ok
      ? []
      : r.errors.map((e) => `${e.field}:${e.constraints.join()}`);
  };
  const pod = EXAMPLES.commanderPod.formatSelection;
  const sealed = EXAMPLES.teamSealed.formatSelection;
  const historic = EXAMPLES.deviceHistoric.formatSelection;

  it('reports missing plan parts and capacity mismatches', () => {
    expect(
      errs({ ...pod, gamePlan: { structure: 'free-for-all' } }, 4),
    ).toContain('formatSelection.gamePlan.mode:required');
    expect(errs({ ...pod, gamePlan: 'pod' }, 4)).toContain(
      'formatSelection.gamePlan:object',
    );
    expect(
      errs(
        {
          ...sealed,
          gamePlan: { mode: 'team-match', structure: 'teams', teamSize: 3 },
        },
        6,
      ),
    ).toContain('formatSelection.gamePlan.teamCount:required');
    expect(errs(sealed, 9)).toContain('capacity:mismatchGamePlan');
    expect(errs(historic, 1)).toEqual(
      expect.arrayContaining([
        'capacity:soloNotAllowed',
        'capacity:mismatchGamePlan',
      ]),
    );
    expect(
      errs(
        {
          ...pod,
          gamePlan: {
            mode: 'multiple-pods',
            structure: 'free-for-all',
            groupCount: 2,
          },
        },
        8,
      ),
    ).toContain('formatSelection.gamePlan.playersPerGame:required');
    expect(
      errs(
        {
          ...pod,
          gamePlan: {
            mode: 'single-game',
            structure: 'free-for-all',
            teamSize: 9,
          },
        },
        4,
      ),
    ).toContain('formatSelection.gamePlan.teamSize:range');
  });

  it('applies client and bracket rules', () => {
    expect(
      errs(
        {
          ...historic,
          settings: {
            digital: {
              client: 'arena',
              clientName: 'Arena',
              availability: 'host-confirmed',
            },
          },
        },
        4,
      ),
    ).toContain('formatSelection.settings.digital.clientName:notAllowed');
    expect(
      errs(
        {
          ...historic,
          settings: {
            digital: { client: 'mtgo', availability: 'host-confirmed' },
          },
        },
        4,
      ),
    ).toContain('formatSelection.settings.digital.client:isIn');
    expect(errs({ ...historic, settings: {} }, 4)).toContain(
      'formatSelection.settings.digital:required',
    );
    expect(errs({ ...pod, settings: { commander: 'yes' } }, 4)).toContain(
      'formatSelection.settings.commander:object',
    );
  });
});

describe('formatSelection malformed references', () => {
  const errs = (sel: unknown, capacity: number) => {
    const r = validateFormatSelection(catalogue, sel, capacity);
    return r.ok
      ? []
      : r.errors.map((e) => `${e.field}:${e.constraints.join()}`);
  };
  const pod = EXAMPLES.commanderPod.formatSelection;
  const oathbreaker = {
    ...pod,
    formatCode: 'oathbreaker',
    profileCode: 'oathbreaker-60',
    gamePlan: { mode: 'single-game', structure: 'duel' },
  };

  it('rejects missing documents, references and items', () => {
    expect(errs(undefined, 4)).toEqual(['formatSelection:object']);
    expect(errs({ ...pod, formatCode: 7 }, 4)).toEqual([
      'formatSelection.profileCode:unknownProfile',
    ]);
    expect(
      errs(
        {
          ...pod,
          gamePlan: {
            mode: 'single-game',
            structure: 'free-for-all',
            playersPerGame: 4,
          },
          modifiers: [{ profileCode: 'x' }],
        },
        4,
      ),
    ).toContain('formatSelection.modifiers[0].formatCode:required');
    expect(errs({ ...pod, settings: undefined }, 4)).toContain(
      'formatSelection.settings.commander:required',
    );
    expect(
      errs(
        {
          ...EXAMPLES.teamSealed.formatSelection,
          settings: { limited: { materials: ['booster'] } },
        },
        6,
      ),
    ).toContain('formatSelection.settings.limited.materials[0]:object');
  });

  it('allows a bracket only on profiles that define it', () => {
    expect(
      validateFormatSelection(
        catalogue,
        { ...oathbreaker, settings: { commander: {} } },
        2,
      ),
    ).toMatchObject({ ok: true });
    expect(
      errs(
        {
          ...oathbreaker,
          settings: { commander: { targetBracket: 2, bracketRevision: REV } },
        },
        2,
      ),
    ).toContain('formatSelection.settings.commander.targetBracket:notAllowed');
  });
});

describe('public text filter', () => {
  it.each([
    ['write me at jace@example.com', 'contact-details'],
    ['+39 333 123 4567', 'contact-details'],
    ['Official MagicSessionPlanner night', 'impersonation'],
    ['Evento dello staff di MSP', 'impersonation'],
    ['If you lose I will kill you', 'threat'],
    ['Se perdi ti ammazzo', 'threat'],
  ])('rejects %s', (text, issue) => {
    expect(publicTextIssue(text)).toBe(issue);
  });

  it.each([
    'Commander night, bring 2 decks',
    'Starts at 20:30, 4 players, 100-card decks',
    'Our staff can lend decks',
    'Draft 2026 season',
  ])('allows %s', (text) => {
    expect(publicTextIssue(text)).toBeNull();
  });
});
