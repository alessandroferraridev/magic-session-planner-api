import type {
  AliasEntry,
  Client,
  Family,
  FormatCatalogue,
  FormatDefinition,
  HostField,
  HubCoverage,
  LayoutRules,
  LocalizedText,
  Medium,
  ProfileGuidance,
  ReviewStatus,
  RulesProfile,
  SourceReference,
} from './types.js';

/**
 * Format catalogue, revision 2026-11-27.1 (application catalogue version, not
 * a Wizards rules date). Content follows formats.md accepted on 27 November
 * 2026. Review status is conservative:
 * - reviewed-summary: only where formats.md records a source check
 *   (community/historical table, Arena state-of-formats update);
 * - needs-review: an authority/source exists but has not been re-verified;
 * - host-declared: no single authority, the host must declare the rules.
 * Guidance values are copied from formats.md; anything it does not state is
 * left undefined so the host declares it instead of a guessed default.
 */
export const CATALOGUE_REVISION = '2026-11-27.1';
export const CATALOGUE_SCHEMA_VERSION = 1;
const SPEC_CHECKED_AT = '2026-11-27';
const WOTC = 'Wizards of the Coast';

const t = (en: string, it: string = en): LocalizedText => ({ en, it });

// Reusable layouts -----------------------------------------------------------
const DUELS: LayoutRules = {
  modes: ['single-game', 'duel-rotation'],
  structures: ['duel'],
  allowsSolo: false,
};
const DUELS_OR_FFA: LayoutRules = {
  modes: ['single-game', 'multiple-pods', 'duel-rotation'],
  structures: ['duel', 'free-for-all'],
  allowsSolo: false,
};
const PODS: LayoutRules = {
  modes: ['single-game', 'multiple-pods'],
  structures: ['free-for-all'],
  allowsSolo: false,
};
const PODS_OR_DUELS: LayoutRules = {
  modes: ['single-game', 'multiple-pods', 'duel-rotation'],
  structures: ['free-for-all', 'duel'],
  allowsSolo: false,
};
const OPEN_HOUSE: LayoutRules = {
  modes: ['single-game', 'multiple-pods', 'duel-rotation', 'team-match'],
  structures: ['duel', 'free-for-all', 'teams', 'asymmetric', 'cooperative'],
  allowsSolo: true,
};

// Profile builders -----------------------------------------------------------
interface ProfileInput {
  code: string;
  label?: LocalizedText;
  status: ReviewStatus;
  source?: SourceReference;
  media?: readonly Medium[];
  clients?: readonly Client[];
  guidance?: ProfileGuidance;
  layout: LayoutRules;
  hostFields: readonly HostField[];
}

function profile(input: ProfileInput): RulesProfile {
  const checked =
    input.status === 'reviewed-summary' || input.status === 'historical';
  return {
    code: input.code,
    label: input.label ?? t('Default', 'Predefinito'),
    reviewStatus: input.status,
    ...(checked ? { checkedAt: SPEC_CHECKED_AT } : {}),
    ...(input.source ? { source: input.source } : {}),
    media: input.media ?? ['paper'],
    ...(input.clients ? { clients: input.clients } : {}),
    guidance: input.guidance ?? {},
    layout: input.layout,
    hostFields: input.hostFields,
  };
}

const wotc = (path: string): SourceReference => ({
  authority: WOTC,
  url: `https://magic.wizards.com/en/${path}`,
});

const BRING_DECK: readonly HostField[] = ['pool-reference', 'proxy-policy'];
const HOUSE_DECLARED: readonly HostField[] = [
  'rules-authority',
  'pool-reference',
  'layout-notes',
];
const PAPER_OR_DEVICE: readonly Medium[] = ['paper', 'device-play'];

function def(
  code: string,
  kind: FormatDefinition['kind'],
  label: LocalizedText,
  families: readonly Family[],
  profiles: readonly RulesProfile[],
  extra: Partial<
    Pick<FormatDefinition, 'lifecycle' | 'scheduledReview' | 'baseCodes'>
  > = {},
): FormatDefinition {
  return {
    code,
    kind,
    label,
    families,
    lifecycle: extra.lifecycle ?? 'active',
    ...(extra.scheduledReview
      ? { scheduledReview: extra.scheduledReview }
      : {}),
    ...(extra.baseCodes ? { baseCodes: extra.baseCodes } : {}),
    profiles,
  };
}

/** 60-card constructed formats sharing layout and disclosure needs. */
function constructed60(
  code: string,
  label: LocalizedText,
  path: string,
  media: readonly Medium[] = ['paper'],
  guidance: ProfileGuidance = {},
): FormatDefinition {
  return def(
    code,
    'base',
    label,
    ['constructed'],
    [
      profile({
        code: `${code}-constructed`,
        status: 'needs-review',
        source: wotc(path),
        media,
        ...(media.includes('device-play')
          ? { clients: ['arena', 'mtgo'] }
          : {}),
        guidance: { mainDeckMin: 60, ...guidance },
        layout: DUELS_OR_FFA,
        hostFields: BRING_DECK,
      }),
    ],
  );
}

/** Limited/prepared-pool recipe. */
function limited(
  code: string,
  label: LocalizedText,
  options: {
    source?: SourceReference;
    families?: readonly Family[];
    hostFields?: readonly HostField[];
    guidance?: ProfileGuidance;
    layout?: LayoutRules;
    media?: readonly Medium[];
    profileCode?: string;
  } = {},
): FormatDefinition {
  const declared = !options.source;
  return def(
    code,
    'preparation-recipe',
    label,
    options.families ?? ['limited'],
    [
      profile({
        code:
          options.profileCode ??
          `${code}-${declared ? 'host-declared' : 'standard'}`,
        status: declared ? 'host-declared' : 'needs-review',
        ...(options.source ? { source: options.source } : {}),
        media: options.media ?? ['paper'],
        ...(options.media?.includes('device-play')
          ? { clients: ['arena', 'mtgo'] }
          : {}),
        guidance: options.guidance ?? {},
        layout: options.layout ?? DUELS_OR_FFA,
        hostFields: [
          ...(declared ? (['rules-authority'] as const) : []),
          ...(options.hostFields ?? ['materials']),
        ],
      }),
    ],
  );
}

// Constructed ---------------------------------------------------------------
const CONSTRUCTED: FormatDefinition[] = [
  constructed60('standard', t('Standard'), 'formats/standard', PAPER_OR_DEVICE),
  constructed60('pioneer', t('Pioneer'), 'formats/pioneer', PAPER_OR_DEVICE),
  constructed60('modern', t('Modern'), 'formats/modern'),
  constructed60('legacy', t('Legacy'), 'formats/legacy'),
  constructed60('vintage', t('Vintage'), 'formats/vintage', ['paper'], {
    restrictedList: true,
  }),
  constructed60('pauper', t('Pauper'), 'formats/pauper'),
  def(
    'commander',
    'base',
    t('Commander (EDH)'),
    ['constructed', 'commander', 'multiplayer'],
    [
      profile({
        code: 'commander-multiplayer',
        label: t('Multiplayer Commander', 'Commander multigiocatore'),
        status: 'needs-review',
        source: wotc('formats/commander'),
        guidance: {
          deckSizeExact: 100,
          singleton: true,
          commander: 'required',
        },
        layout: PODS_OR_DUELS,
        hostFields: ['pool-reference', 'proxy-policy', 'commander', 'bracket'],
      }),
    ],
  ),
  def(
    'standard-brawl',
    'base',
    t('Standard Brawl'),
    ['constructed', 'commander'],
    [
      profile({
        code: 'standard-brawl-60',
        status: 'needs-review',
        source: {
          authority: WOTC,
          url: 'https://wpn.wizards.com/en/news/brawl-quick-guide-magics-new-format',
        },
        media: PAPER_OR_DEVICE,
        clients: ['arena'],
        guidance: { deckSizeExact: 60, singleton: true, commander: 'required' },
        layout: PODS_OR_DUELS,
        hostFields: ['pool-reference', 'proxy-policy', 'commander'],
      }),
    ],
  ),
  def(
    'oathbreaker',
    'base',
    t('Oathbreaker'),
    ['constructed', 'commander', 'multiplayer'],
    [
      profile({
        code: 'oathbreaker-60',
        status: 'needs-review',
        source: {
          authority: 'Oathbreaker Rules Committee',
          url: 'https://oathbreakermtg.org/rules/',
        },
        guidance: {
          deckSizeExact: 60,
          singleton: true,
          commander: 'required',
          startingLife: 20,
        },
        layout: PODS_OR_DUELS,
        hostFields: ['pool-reference', 'proxy-policy', 'commander'],
      }),
    ],
  ),
  def(
    'freeform',
    'base',
    t('Freeform / kitchen table', 'Freeform / partita casalinga'),
    ['constructed', 'custom'],
    [
      profile({
        code: 'freeform-declared',
        status: 'host-declared',
        source: wotc('formats/freeform'),
        layout: OPEN_HOUSE,
        hostFields: [...HOUSE_DECLARED, 'proxy-policy'],
      }),
    ],
  ),
];

// Limited and prepared pools ------------------------------------------------
const PRODUCT = ['materials'] as const;
const LIMITED: FormatDefinition[] = [
  limited('booster-draft', t('Booster Draft'), {
    source: wotc('formats/booster-draft'),
    guidance: { mainDeckMin: 40 },
    media: PAPER_OR_DEVICE,
  }),
  limited('pick-two-draft', t('Pick-Two Draft'), {
    source: wotc('formats/pick-two-draft'),
  }),
  limited('sealed-deck', t('Sealed Deck'), {
    source: wotc('formats/sealed-deck'),
    guidance: { mainDeckMin: 40 },
    media: PAPER_OR_DEVICE,
  }),
  limited(
    'commander-draft',
    t('Commander Limited: draft', 'Commander Limited: draft'),
    {
      source: wotc('formats/commander-limited'),
      families: ['limited', 'commander'],
      hostFields: [...PRODUCT, 'commander'],
      guidance: { mainDeckMin: 60, commander: 'required' },
      layout: PODS,
    },
  ),
  limited('commander-box-league', t('Commander Box League'), {
    source: wotc('formats/commander-limited'),
    families: ['limited', 'commander'],
    hostFields: [...PRODUCT, 'commander'],
    guidance: { deckSizeExact: 60, commander: 'required' },
    layout: PODS,
  }),
  limited(
    'commander-sealed',
    t(
      'Commander sealed (product-specific)',
      'Commander sealed (specifico del prodotto)',
    ),
    {
      families: ['limited', 'commander'],
      hostFields: [...PRODUCT, 'commander'],
      layout: PODS,
    },
  ),
  limited('conspiracy-draft', t('Conspiracy draft'), {
    source: wotc('formats/conspiracy'),
    families: ['limited', 'multiplayer'],
    layout: PODS,
  }),
  limited('team-booster-draft', t('Team Booster Draft'), {
    source: wotc('formats/team-booster-draft'),
    families: ['limited', 'teams'],
    hostFields: [...PRODUCT, 'teams'],
    layout: {
      modes: ['team-match'],
      structures: ['teams'],
      teamSize: 3,
      allowsSolo: false,
    },
  }),
  limited('team-sealed', t('Team Sealed Deck'), {
    source: wotc('formats/team-sealed-deck'),
    families: ['limited', 'teams'],
    hostFields: [...PRODUCT, 'teams'],
    layout: {
      modes: ['team-match'],
      structures: ['teams'],
      teamSize: 3,
      allowsSolo: false,
    },
    profileCode: 'three-player-team-sealed',
  }),
  limited('cube-draft', t('Cube draft'), {
    families: ['limited', 'cube'],
    hostFields: ['cube'],
  }),
  limited('cube-sealed', t('Cube sealed'), {
    families: ['limited', 'cube'],
    hostFields: ['cube'],
  }),
  limited('winston-draft', t('Winston draft'), {
    source: {
      authority: WOTC,
      url: 'https://magic.wizards.com/en/news/feature/winston-draft-2005-03-25',
    },
    hostFields: ['shared-pool'],
    layout: DUELS,
  }),
  limited('winchester-draft', t('Winchester draft'), {
    hostFields: ['shared-pool'],
    layout: DUELS,
  }),
  limited('grid-draft', t('Grid draft'), {
    hostFields: ['shared-pool'],
    layout: DUELS,
  }),
  limited('rochester-draft', t('Rochester draft'), {
    hostFields: ['materials'],
  }),
  limited('solomon-draft', t('Solomon draft'), {
    hostFields: ['shared-pool'],
    layout: DUELS,
  }),
  limited('rotisserie-draft', t('Rotisserie draft'), {
    hostFields: ['shared-pool'],
  }),
  limited('chaos-draft', t('Chaos draft'), { hostFields: ['materials'] }),
  limited('jumpstart', t('Jumpstart'), {
    source: wotc('product-guide'),
    hostFields: ['materials'],
  }),
  limited('pack-wars', t('Mini-Master / Pack Wars'), {
    hostFields: ['materials'],
  }),
];

// Multiplayer structures and modifiers --------------------------------------
function recipe(
  code: string,
  label: LocalizedText,
  families: readonly Family[],
  layout: LayoutRules,
  hostFields: readonly HostField[],
  options: {
    source?: SourceReference;
    baseCodes?: readonly string[];
    profileCode?: string;
  } = {},
): FormatDefinition {
  const declared = !options.source;
  return def(
    code,
    'modifier-recipe',
    label,
    families,
    [
      profile({
        code:
          options.profileCode ??
          `${code}-${declared ? 'host-declared' : 'standard'}`,
        status: declared ? 'host-declared' : 'needs-review',
        ...(options.source ? { source: options.source } : {}),
        layout,
        hostFields: [
          ...(declared ? (['rules-authority'] as const) : []),
          ...(options.baseCodes?.length === 1
            ? []
            : (['base-format'] as const)),
          ...hostFields,
        ],
      }),
    ],
    { baseCodes: options.baseCodes ?? [] },
  );
}

const COMPREHENSIVE_RULES = wotc('rules');
const MULTIPLAYER: FormatDefinition[] = [
  recipe(
    'two-headed-giant',
    t('Two-Headed Giant (2HG)', 'Gigante a Due Teste (2HG)'),
    ['multiplayer', 'teams'],
    {
      modes: ['single-game', 'multiple-pods'],
      structures: ['teams'],
      playersPerGame: 4,
      teamSize: 2,
      allowsSolo: false,
    },
    ['teams'],
    { source: wotc('formats/two-headed-giant') },
  ),
  recipe(
    'planechase',
    t('Planechase'),
    ['multiplayer'],
    PODS_OR_DUELS,
    ['planar-deck'],
    {
      source: wotc('formats/planechase'),
    },
  ),
  recipe(
    'archenemy',
    t('Archenemy'),
    ['multiplayer', 'asymmetric'],
    {
      modes: ['single-game', 'multiple-pods'],
      structures: ['asymmetric'],
      allowsSolo: false,
    },
    ['roles', 'scheme-deck'],
    {
      source: wotc('formats/archenemy'),
    },
  ),
  recipe(
    'archenemy-commander',
    t('Archenemy Commander'),
    ['multiplayer', 'asymmetric', 'commander'],
    {
      modes: ['single-game', 'multiple-pods'],
      structures: ['asymmetric'],
      allowsSolo: false,
    },
    ['commander', 'roles', 'scheme-deck'],
    {
      source: wotc('formats/archenemy-commander'),
      baseCodes: ['commander'],
    },
  ),
  recipe(
    'supervillain-rumble',
    t('Supervillain Rumble'),
    ['multiplayer', 'commander'],
    PODS,
    ['commander', 'scheme-deck'],
    {
      source: wotc('formats/archenemy-commander'),
      baseCodes: ['commander'],
    },
  ),
  recipe(
    'vanguard',
    t('Vanguard'),
    ['multiplayer'],
    DUELS_OR_FFA,
    ['vanguard'],
    { source: COMPREHENSIVE_RULES },
  ),
  recipe(
    'emperor',
    t('Emperor', 'Imperatore'),
    ['multiplayer', 'teams'],
    {
      modes: ['single-game'],
      structures: ['teams'],
      playersPerGame: 6,
      teamSize: 3,
      allowsSolo: false,
    },
    ['teams', 'roles'],
    {
      source: {
        authority: WOTC,
        url: 'https://magic.wizards.com/en/news/feature/casual-formats-2008-08-11',
      },
    },
  ),
  recipe(
    'grand-melee',
    t('Grand Melee', 'Grande Mischia'),
    ['multiplayer'],
    { modes: ['single-game'], structures: ['free-for-all'], allowsSolo: false },
    ['layout-notes'],
    { source: COMPREHENSIVE_RULES },
  ),
  recipe(
    'star',
    t('Star / pentagram', 'Stella / pentagramma'),
    ['multiplayer'],
    {
      modes: ['single-game'],
      structures: ['free-for-all'],
      playersPerGame: 5,
      allowsSolo: false,
    },
    ['roles', 'layout-notes'],
  ),
  recipe(
    'cooperative-custom',
    t(
      'Cooperative / Horde / product adventure',
      'Cooperativo / Orda / avventura di prodotto',
    ),
    ['multiplayer', 'cooperative', 'custom'],
    {
      modes: ['single-game', 'multiple-pods'],
      structures: ['cooperative'],
      allowsSolo: true,
    },
    ['roles', 'layout-notes'],
  ),
  def(
    'shared-library-custom',
    'preparation-recipe',
    t(
      'Battle Box / shared library / Type 4 / Forgetful Fish',
      'Battle Box / mazzo condiviso / Type 4 / Forgetful Fish',
    ),
    ['multiplayer', 'custom'],
    [
      profile({
        code: 'shared-library-host-declared',
        status: 'host-declared',
        layout: { ...PODS_OR_DUELS, allowsSolo: false },
        hostFields: ['rules-authority', 'shared-pool', 'layout-notes'],
      }),
    ],
  ),
];

// Community and historical --------------------------------------------------
function community(
  code: string,
  kind: 'community' | 'historical',
  label: LocalizedText,
  families: readonly Family[],
  options: {
    source?: SourceReference;
    guidance?: ProfileGuidance;
    layout?: LayoutRules;
    hostFields?: readonly HostField[];
    lifecycle?: FormatDefinition['lifecycle'];
  },
): FormatDefinition {
  const reviewed = Boolean(options.source);
  return def(
    code,
    kind,
    label,
    families,
    [
      profile({
        code: `${code}-${reviewed ? 'reference' : 'host-declared'}`,
        status: reviewed
          ? kind === 'historical'
            ? 'historical'
            : 'reviewed-summary'
          : 'host-declared',
        ...(options.source ? { source: options.source } : {}),
        guidance: reviewed ? (options.guidance ?? {}) : {},
        layout: options.layout ?? DUELS_OR_FFA,
        hostFields: [
          ...(reviewed ? [] : (['rules-authority'] as const)),
          ...(options.hostFields ?? BRING_DECK),
        ],
      }),
    ],
    { lifecycle: options.lifecycle ?? 'active' },
  );
}

const COMMUNITY: FormatDefinition[] = [
  community(
    'duel-commander',
    'community',
    t('Duel Commander'),
    ['community', 'commander'],
    {
      source: {
        authority: 'Duel Commander Committee',
        url: 'https://www.duelcommander.org/',
      },
      guidance: {
        deckSizeExact: 100,
        singleton: true,
        commander: 'required',
        startingLife: 20,
      },
      layout: DUELS,
      hostFields: [...BRING_DECK, 'commander'],
    },
  ),
  community(
    'pauper-commander',
    'community',
    t('Pauper Commander (PDH)'),
    ['community', 'commander'],
    {
      source: {
        authority: 'PDH Rules Committee',
        url: 'https://pdhhomebase.com/rules/',
      },
      guidance: { singleton: true, commander: 'required', startingLife: 30 },
      layout: PODS_OR_DUELS,
      hostFields: [...BRING_DECK, 'commander'],
    },
  ),
  community(
    'canadian-highlander',
    'community',
    t('Canadian Highlander'),
    ['community', 'highlander'],
    {
      source: {
        authority: 'Canadian Highlander',
        url: 'https://canadianhighlander.ca/about/',
      },
      guidance: {
        mainDeckMin: 100,
        singleton: true,
        commander: 'none',
        pointsBudget: 10,
      },
      hostFields: [...BRING_DECK, 'points'],
    },
  ),
  community(
    'premodern',
    'community',
    t('Premodern'),
    ['community', 'historical', 'constructed'],
    {
      source: {
        authority: 'Premodern',
        url: 'https://www.premodernmagic.com/',
      },
    },
  ),
  community(
    'middle-school',
    'community',
    t('Middle School'),
    ['community', 'historical', 'constructed'],
    {
      source: {
        authority: 'Middle School',
        url: 'https://www.eternalcentral.com/middleschoolrules/',
      },
    },
  ),
  community(
    'old-school',
    'community',
    t('Old School (93/94)'),
    ['community', 'historical', 'constructed'],
    {
      hostFields: [...BRING_DECK, 'historical-cutoff'],
    },
  ),
  community(
    'australian-highlander',
    'community',
    t('Australian / pointed Highlander', 'Highlander australiano / a punti'),
    ['community', 'highlander'],
    {
      hostFields: [...BRING_DECK, 'points'],
    },
  ),
  community(
    'european-highlander',
    'community',
    t('European / regional Highlander', 'Highlander europeo / regionale'),
    ['community', 'highlander'],
    {},
  ),
  community(
    'peasant',
    'community',
    t('Peasant'),
    ['community', 'constructed'],
    {},
  ),
  community(
    'artisan',
    'community',
    t('Artisan'),
    ['community', 'constructed'],
    {},
  ),
  community(
    'singleton',
    'community',
    t('Singleton variants', 'Varianti singleton'),
    ['community', 'constructed'],
    {},
  ),
  def(
    'historical-constructed',
    'historical',
    t(
      'Historical constructed (Extended, Block, former formats)',
      'Constructed storici (Extended, Block, formati passati)',
    ),
    ['historical', 'constructed'],
    [
      profile({
        code: 'historical-constructed-declared',
        status: 'host-declared',
        layout: DUELS_OR_FFA,
        hostFields: [
          'rules-authority',
          'pool-reference',
          'historical-cutoff',
          'proxy-policy',
        ],
      }),
    ],
    { lifecycle: 'historical' },
  ),
  def(
    'custom',
    'custom',
    t('Custom / house format', 'Personalizzato / formato della casa'),
    ['custom'],
    [
      profile({
        code: 'custom-host-declared',
        status: 'host-declared',
        media: PAPER_OR_DEVICE,
        clients: ['host-declared'],
        layout: OPEN_HOUSE,
        hostFields: [
          'custom-label',
          'rules-authority',
          'pool-reference',
          'layout-notes',
        ],
      }),
    ],
  ),
];

// Digital formats at a physical gathering -----------------------------------
const ARENA_UPDATE: SourceReference = {
  authority: WOTC,
  url: 'https://magic.wizards.com/en/news/mtg-arena/state-of-the-formats-2026',
};

function digital(
  code: string,
  label: LocalizedText,
  client: Client,
  source: SourceReference,
  options: {
    guidance?: ProfileGuidance;
    layout?: LayoutRules;
    families?: readonly Family[];
    profileCode?: string;
    status?: ReviewStatus;
    hostFields?: readonly HostField[];
  } = {},
): RulesProfile[] {
  return [
    profile({
      code: options.profileCode ?? `${code}-${client}`,
      status: options.status ?? 'needs-review',
      source,
      media: ['device-play'],
      clients: [client],
      guidance: options.guidance ?? {},
      layout: options.layout ?? DUELS,
      hostFields: ['digital-client', 'devices', ...(options.hostFields ?? [])],
    }),
  ];
}

const DIGITAL: FormatDefinition[] = [
  def(
    'alchemy',
    'base',
    t('Alchemy'),
    ['digital', 'constructed'],
    digital('alchemy', t('Alchemy'), 'arena', wotc('mtgarena/alchemy'), {
      status: 'reviewed-summary',
    }),
    {
      scheduledReview: {
        date: '2027-02-02',
        note: 'Arena announced Alchemy retirement for this date (state of the formats, September 2026); review before it takes effect.',
      },
    },
  ),
  def(
    'historic',
    'base',
    t('Historic'),
    ['digital', 'constructed'],
    digital('historic', t('Historic'), 'arena', wotc('formats/historic')),
  ),
  def(
    'timeless',
    'base',
    t('Timeless'),
    ['digital', 'constructed'],
    digital('timeless', t('Timeless'), 'arena', wotc('formats/timeless'), {
      guidance: { restrictedList: true },
    }),
  ),
  def(
    'arena-brawl',
    'base',
    t(
      'Brawl (Arena, formerly Historic Brawl)',
      'Brawl (Arena, ex Historic Brawl)',
    ),
    ['digital', 'commander'],
    digital('arena-brawl', t('Brawl'), 'arena', wotc('formats/brawl'), {
      profileCode: 'arena-brawl-100',
      guidance: {
        deckSizeExact: 100,
        singleton: true,
        commander: 'required',
        startingLife: 25,
      },
      layout: PODS_OR_DUELS,
    }),
  ),
  def(
    'arena-competitive-brawl',
    'base',
    t('Competitive Brawl (Arena)', 'Brawl competitivo (Arena)'),
    ['digital', 'commander'],
    digital(
      'arena-competitive-brawl',
      t('Competitive Brawl'),
      'arena',
      ARENA_UPDATE,
      { status: 'reviewed-summary' },
    ),
  ),
  def(
    'mtgo-commander-1v1',
    'base',
    t('Commander 1v1 (MTGO)'),
    ['digital', 'commander'],
    digital(
      'mtgo-commander-1v1',
      t('Commander 1v1'),
      'mtgo',
      wotc('formats/commander-1v1'),
      {
        guidance: { commander: 'required' },
      },
    ),
  ),
  def(
    'momir-basic',
    'base',
    t('Momir Basic'),
    ['digital'],
    digital(
      'momir-basic',
      t('Momir Basic'),
      'mtgo',
      wotc('formats/momir-basic'),
    ),
  ),
  def(
    'digital-custom',
    'custom',
    t(
      'Other digital client or event format',
      'Altro formato digitale (client o evento)',
    ),
    ['digital', 'custom'],
    [
      profile({
        code: 'digital-custom-host-declared',
        status: 'host-declared',
        media: ['device-play'],
        clients: ['arena', 'mtgo', 'host-declared'],
        layout: { ...PODS_OR_DUELS, allowsSolo: false },
        hostFields: [
          'custom-label',
          'rules-authority',
          'digital-client',
          'devices',
          'layout-notes',
        ],
      }),
    ],
  ),
];

// Aliases and official hub coverage -----------------------------------------
const ALIASES: AliasEntry[] = [
  { alias: 'EDH', targets: ['commander'] },
  { alias: 'Elder Dragon Highlander', targets: ['commander'] },
  {
    alias: 'cEDH',
    targets: ['commander'],
    suggestedIntent: 'competitive',
    note: 'Competitive Commander intent and bracket, not a separate ban list.',
  },
  {
    alias: 'Brawl',
    targets: ['standard-brawl', 'arena-brawl', 'arena-competitive-brawl'],
  },
  { alias: 'Historic Brawl', targets: ['arena-brawl'] },
  {
    alias: 'Highlander',
    targets: [
      'canadian-highlander',
      'australian-highlander',
      'european-highlander',
    ],
  },
  {
    alias: 'Commander 1v1',
    targets: ['duel-commander', 'mtgo-commander-1v1', 'custom'],
  },
  { alias: 'French Commander', targets: ['duel-commander'] },
  { alias: 'PDH', targets: ['pauper-commander'] },
  { alias: 'Pauper EDH', targets: ['pauper-commander'] },
  { alias: '2HG', targets: ['two-headed-giant'] },
  {
    alias: 'Explorer',
    targets: ['pioneer'],
    note: 'Former Arena name of Pioneer (September 2026 update); not a second card pool.',
  },
  { alias: 'Kitchen table', targets: ['freeform'] },
  { alias: 'Casual', targets: ['freeform'] },
  {
    alias: 'Draft',
    targets: ['booster-draft', 'cube-draft', 'pick-two-draft'],
  },
  {
    alias: 'Sealed',
    targets: ['sealed-deck', 'cube-sealed', 'commander-sealed'],
  },
  { alias: 'Cube', targets: ['cube-draft', 'cube-sealed'] },
  { alias: 'Horde', targets: ['cooperative-custom'] },
  { alias: 'Battle Box', targets: ['shared-library-custom'] },
  { alias: 'Type 4', targets: ['shared-library-custom'] },
  { alias: 'Forgetful Fish', targets: ['shared-library-custom'] },
  { alias: 'Mini-Master', targets: ['pack-wars'] },
  { alias: '93/94', targets: ['old-school'] },
  { alias: 'Tiny Leaders', targets: ['custom'] },
  { alias: "Judge's Tower", targets: ['custom'] },
  { alias: 'Penny Dreadful', targets: ['digital-custom'] },
  { alias: 'Extended', targets: ['historical-constructed'] },
  { alias: 'Block Constructed', targets: ['historical-constructed'] },
];

const OFFICIAL_HUB: HubCoverage[] = [
  { label: 'Commander', codes: ['commander'] },
  { label: 'Booster Draft', codes: ['booster-draft'] },
  { label: 'Pick-Two Draft', codes: ['pick-two-draft'] },
  { label: 'Standard', codes: ['standard'] },
  { label: 'Pioneer', codes: ['pioneer'] },
  { label: 'Modern', codes: ['modern'] },
  { label: 'Sealed Deck', codes: ['sealed-deck'] },
  { label: 'Alchemy', codes: ['alchemy'] },
  { label: 'Historic', codes: ['historic'] },
  { label: 'Timeless', codes: ['timeless'] },
  {
    label: 'Commander Limited',
    codes: ['commander-draft', 'commander-box-league', 'commander-sealed'],
  },
  { label: 'Pauper', codes: ['pauper'] },
  { label: 'Brawl', codes: ['arena-brawl', 'standard-brawl'] },
  { label: 'Conspiracy', codes: ['conspiracy-draft'] },
  { label: 'Two-Headed Giant', codes: ['two-headed-giant'] },
  { label: 'Legacy', codes: ['legacy'] },
  { label: 'Vintage', codes: ['vintage'] },
  { label: 'Planechase', codes: ['planechase'] },
  { label: 'Archenemy', codes: ['archenemy'] },
  { label: 'Archenemy Commander', codes: ['archenemy-commander'] },
  { label: 'Oathbreaker', codes: ['oathbreaker'] },
  { label: 'Team Booster Draft', codes: ['team-booster-draft'] },
  { label: 'Team Sealed Deck', codes: ['team-sealed'] },
  { label: 'Freeform', codes: ['freeform'] },
  { label: 'Momir Basic', codes: ['momir-basic'] },
  { label: 'Commander 1v1', codes: ['mtgo-commander-1v1'] },
];

export const FORMAT_CATALOGUE: FormatCatalogue = {
  revision: CATALOGUE_REVISION,
  schemaVersion: CATALOGUE_SCHEMA_VERSION,
  definitions: [
    ...CONSTRUCTED,
    ...LIMITED,
    ...MULTIPLAYER,
    ...COMMUNITY,
    ...DIGITAL,
  ],
  aliases: ALIASES,
  officialHub: OFFICIAL_HUB,
};
