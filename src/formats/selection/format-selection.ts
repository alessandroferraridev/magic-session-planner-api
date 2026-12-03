import type { FieldError } from '../../common/errors/api-error.js';
import { publicTextIssue } from '../../common/validation/public-text-filter.js';
import { checkText } from '../../common/validation/text-rules.js';
import {
  GAME_MODES,
  MEDIA,
  PLAY_INTENTS,
  STRUCTURES,
  type FormatCatalogue,
  type FormatDefinition,
  type GameMode,
  type HostField,
  type LayoutRules,
  type Medium,
  type PlayIntent,
  type RulesProfile,
  type Structure,
} from '../catalogue/types.js';

/**
 * Typed, declarative validation of a session's formatSelection (formats.md
 * "Session configuration schema" and "Required host fields"). Every profile
 * host field maps to one bounded block; blocks the profile does not use are
 * rejected, unknown keys are rejected, and nothing is guessed. The output is
 * the sanitized snapshot stored with the session plus its slot plan.
 */

export const MAX_SELECTION_BYTES = 8 * 1024;
export const MAX_MODIFIERS = 4;
export const MIN_CAPACITY = 1;
export const MAX_CAPACITY = 16;

const SUPPLY = ['bring-own', 'host-provided', 'mixed'] as const;
const PROXY = ['none', 'by-agreement', 'allowed'] as const;
const POOL_REFERENCE = ['current', 'frozen'] as const;
const OWNERSHIP = ['keep', 'return', 'redistribute'] as const;
const RETURN = ['return', 'keep'] as const;
const ALLOCATION = ['per-player', 'per-team', 'shared'] as const;
const UNITS = ['booster', 'pack', 'box', 'deck', 'kit', 'other'] as const;
const PROVIDER = ['host', 'players', 'mixed'] as const;
const AVAILABILITY = ['host-confirmed', 'players-check'] as const;
const LANDS = ['bring-own', 'host-provided'] as const;
const MATCH_STRUCTURES = ['duel', 'teams'] as const;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface FormatReference {
  formatCode: string;
  profileCode: string;
}

export interface GamePlan {
  mode: GameMode;
  structure: Structure;
  playersPerGame?: number;
  teamSize?: number;
  teamCount?: number;
  groupCount?: number;
  matchesPerTeamPairing?: number;
  matchStructure?: (typeof MATCH_STRUCTURES)[number];
}

export interface FormatSelection {
  formatCode: string;
  formatRevision: string;
  profileCode: string;
  schemaVersion: number;
  medium: Medium;
  playIntent: PlayIntent;
  gamePlan: GamePlan;
  base?: FormatReference;
  modifiers?: FormatReference[];
  settings: Record<string, unknown>;
  logistics: Record<string, unknown>;
}

/** Planned slots: groups (games/pods), optional teams and unique roles. */
export interface SlotPlan {
  groups: {
    index: number;
    size: number;
    teams: { index: number; size: number }[];
    roles: { role: string; perGame: number }[];
  }[];
}

export type SelectionResult =
  | {
      ok: true;
      selection: FormatSelection;
      plan: SlotPlan;
      /** Compact discovery/detail label inputs. */
      summary: {
        primaryCode: string;
        baseCode: string | null;
        modifierCodes: string[];
        families: string[];
        customLabel: string | null;
      };
    }
  | { ok: false; kind: 'schema' | 'revision' | 'invalid'; errors: FieldError[] }
  | { ok: false; kind: 'content'; errors: FieldError[] };

type Obj = Record<string, unknown>;

class Checker {
  readonly errors: FieldError[] = [];
  content: FieldError[] = [];

  fail(field: string, constraint: string) {
    this.errors.push({ field, constraints: [constraint] });
  }

  object(value: unknown, path: string, keys: readonly string[]): Obj | null {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      this.fail(path, 'object');
      return null;
    }
    for (const key of Object.keys(value))
      if (!keys.includes(key)) this.fail(`${path}.${key}`, 'unknownField');
    return value as Obj;
  }

  oneOf<T extends string>(
    value: unknown,
    path: string,
    list: readonly T[],
    required = true,
  ): T | undefined {
    if (value === undefined) {
      if (required) this.fail(path, 'required');
      return undefined;
    }
    if (
      typeof value !== 'string' ||
      !(list as readonly string[]).includes(value)
    ) {
      this.fail(path, 'isIn');
      return undefined;
    }
    return value as T;
  }

  int(
    value: unknown,
    path: string,
    min: number,
    max: number,
    required = true,
  ): number | undefined {
    if (value === undefined) {
      if (required) this.fail(path, 'required');
      return undefined;
    }
    if (
      !Number.isInteger(value) ||
      (value as number) < min ||
      (value as number) > max
    ) {
      this.fail(path, 'range');
      return undefined;
    }
    return value as number;
  }

  bool(value: unknown, path: string): boolean | undefined {
    if (typeof value !== 'boolean') {
      this.fail(path, value === undefined ? 'required' : 'boolean');
      return undefined;
    }
    return value;
  }

  /** Public plain text: text rules plus the deterministic content filter. */
  text(
    value: unknown,
    path: string,
    min: number,
    max: number,
    options: { required?: boolean; multiline?: boolean } = {},
  ): string | undefined {
    if (value === undefined) {
      if (options.required !== false) this.fail(path, 'required');
      return undefined;
    }
    if (typeof value !== 'string') {
      this.fail(path, 'string');
      return undefined;
    }
    const check = checkText(value, min, max, { multiline: options.multiline });
    if (!check.ok) {
      this.fail(path, check.reason);
      return undefined;
    }
    if (publicTextIssue(check.value)) {
      this.content.push({ field: path, constraints: ['contentNotAllowed'] });
      return undefined;
    }
    return check.value;
  }

  date(value: unknown, path: string, required = true): string | undefined {
    if (value === undefined) {
      if (required) this.fail(path, 'required');
      return undefined;
    }
    if (
      typeof value !== 'string' ||
      !ISO_DATE.test(value) ||
      Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    ) {
      this.fail(path, 'date');
      return undefined;
    }
    return value;
  }
}

/** Drops undefined members so the stored snapshot is canonical. */
function clean<T extends Obj>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== undefined),
  ) as T;
}

/** settings key → host field that allows it. */
const SETTINGS_FIELD: Record<string, HostField | 'any'> = {
  pool: 'pool-reference',
  commander: 'commander',
  points: 'points',
  limited: 'materials',
  cube: 'cube',
  sharedPool: 'shared-pool',
  roles: 'roles',
  planarDeck: 'planar-deck',
  schemeDeck: 'scheme-deck',
  vanguard: 'vanguard',
  digital: 'digital-client',
  rules: 'rules-authority',
  custom: 'custom-label',
  historical: 'historical-cutoff',
  layoutNotes: 'layout-notes',
  houseRules: 'any',
};

/** logistics key → host field that allows it. */
const LOGISTICS_FIELD: Record<string, HostField | 'any'> = {
  deckSupply: 'proxy-policy',
  proxyPolicy: 'proxy-policy',
  productSupply: 'materials',
  basicLands: 'materials',
  poolOwnership: 'materials',
  devices: 'devices',
  networkAvailable: 'devices',
  powerAvailable: 'devices',
  notes: 'any',
};

function findProfile(
  catalogue: FormatCatalogue,
  ref: FormatReference,
): { definition: FormatDefinition; profile: RulesProfile } | null {
  const definition = catalogue.definitions.find(
    (d) => d.code === ref.formatCode,
  );
  const profile = definition?.profiles.find((p) => p.code === ref.profileCode);
  return definition && profile ? { definition, profile } : null;
}

function reference(
  c: Checker,
  value: unknown,
  path: string,
): FormatReference | null {
  const o = c.object(value, path, ['formatCode', 'profileCode']);
  if (!o) return null;
  const formatCode =
    typeof o.formatCode === 'string' ? o.formatCode : undefined;
  const profileCode =
    typeof o.profileCode === 'string' ? o.profileCode : undefined;
  if (!formatCode) c.fail(`${path}.formatCode`, 'required');
  if (!profileCode) c.fail(`${path}.profileCode`, 'required');
  return formatCode && profileCode ? { formatCode, profileCode } : null;
}

export function validateFormatSelection(
  catalogue: FormatCatalogue,
  raw: unknown,
  capacity: number,
): SelectionResult {
  const c = new Checker();
  const P = 'formatSelection';
  if (JSON.stringify(raw ?? null).length > MAX_SELECTION_BYTES)
    return {
      ok: false,
      kind: 'invalid',
      errors: [{ field: P, constraints: ['maxSize'] }],
    };
  const s = c.object(raw, P, [
    'formatCode',
    'formatRevision',
    'profileCode',
    'schemaVersion',
    'medium',
    'playIntent',
    'gamePlan',
    'base',
    'modifiers',
    'settings',
    'logistics',
  ]);
  if (!s) return { ok: false, kind: 'invalid', errors: c.errors };

  if (s.schemaVersion !== catalogue.schemaVersion)
    return {
      ok: false,
      kind: 'schema',
      errors: [{ field: `${P}.schemaVersion`, constraints: ['unsupported'] }],
    };
  if (s.formatRevision !== catalogue.revision)
    return {
      ok: false,
      kind: 'revision',
      errors: [{ field: `${P}.formatRevision`, constraints: ['notCurrent'] }],
    };

  const primary =
    typeof s.formatCode === 'string' && typeof s.profileCode === 'string'
      ? findProfile(catalogue, {
          formatCode: s.formatCode,
          profileCode: s.profileCode,
        })
      : null;
  if (!primary) {
    c.fail(`${P}.profileCode`, 'unknownProfile');
    return { ok: false, kind: 'invalid', errors: c.errors };
  }
  const { definition, profile } = primary;
  if (definition.lifecycle === 'retired') c.fail(`${P}.formatCode`, 'retired');

  const medium = c.oneOf(s.medium, `${P}.medium`, MEDIA);
  if (medium && !profile.media.includes(medium))
    c.fail(`${P}.medium`, 'notSupported');
  const playIntent = c.oneOf(s.playIntent, `${P}.playIntent`, PLAY_INTENTS);

  // Required host fields: the primary profile plus pinned dependencies.
  const fields = new Set<HostField>(profile.hostFields);
  const layouts: LayoutRules[] = [profile.layout];
  const families = new Set<string>(definition.families);

  let base: FormatReference | undefined;
  const singleBase =
    definition.baseCodes && definition.baseCodes.length === 1
      ? definition.baseCodes[0]
      : undefined;
  if (fields.has('base-format')) {
    const ref = reference(c, s.base, `${P}.base`);
    const found = ref ? findProfile(catalogue, ref) : null;
    if (ref && !found) c.fail(`${P}.base`, 'unknownProfile');
    if (found) {
      const allowed = definition.baseCodes ?? [];
      if (
        !['base', 'community', 'historical'].includes(found.definition.kind) ||
        (allowed.length > 0 && !allowed.includes(found.definition.code))
      ) {
        c.fail(`${P}.base`, 'incompatibleBase');
      } else {
        base = ref ?? undefined;
        for (const f of found.profile.hostFields) fields.add(f);
        for (const f of found.definition.families) families.add(f);
        if (medium && !found.profile.media.includes(medium))
          c.fail(`${P}.medium`, 'notSupported');
      }
    }
  } else if (s.base !== undefined) {
    c.fail(`${P}.base`, 'notAllowed');
  }

  const modifiers: FormatReference[] = [];
  if (s.modifiers !== undefined) {
    if (!Array.isArray(s.modifiers) || s.modifiers.length > MAX_MODIFIERS) {
      c.fail(`${P}.modifiers`, 'maxItems');
    } else {
      s.modifiers.forEach((m, i) => {
        const path = `${P}.modifiers[${i}]`;
        const ref = reference(c, m, path);
        const found = ref ? findProfile(catalogue, ref) : null;
        if (!ref) return;
        if (!found || found.definition.kind !== 'modifier-recipe') {
          c.fail(path, 'notAModifier');
          return;
        }
        const duplicate =
          ref.formatCode === definition.code ||
          modifiers.some((x) => x.formatCode === ref.formatCode);
        if (duplicate) {
          c.fail(path, 'duplicate');
          return;
        }
        const allowed = found.definition.baseCodes ?? [];
        const baseCode = base?.formatCode ?? singleBase ?? definition.code;
        if (allowed.length > 0 && !allowed.includes(baseCode)) {
          c.fail(path, 'incompatibleBase');
          return;
        }
        modifiers.push(ref);
        layouts.push(found.profile.layout);
        for (const f of found.definition.families) families.add(f);
        // The modifier supplies its own rules; its base is the selection.
        for (const f of found.profile.hostFields)
          if (f !== 'base-format') fields.add(f);
      });
    }
  }
  if (medium === 'device-play') {
    fields.add('digital-client');
    fields.add('devices');
  }

  const gamePlan = checkGamePlan(
    c,
    s.gamePlan,
    `${P}.gamePlan`,
    layouts,
    fields,
    capacity,
  );
  const settings = checkSettings(
    c,
    s.settings,
    `${P}.settings`,
    fields,
    profile,
    catalogue.revision,
  );
  const logistics = checkLogistics(c, s.logistics, `${P}.logistics`, fields);

  if (c.errors.length > 0)
    return { ok: false, kind: 'invalid', errors: c.errors };
  if (c.content.length > 0)
    return { ok: false, kind: 'content', errors: c.content };

  const selection: FormatSelection = clean({
    formatCode: definition.code,
    formatRevision: catalogue.revision,
    profileCode: profile.code,
    schemaVersion: catalogue.schemaVersion,
    medium: medium as Medium,
    playIntent: playIntent as PlayIntent,
    gamePlan: gamePlan as GamePlan,
    base,
    modifiers: modifiers.length > 0 ? modifiers : undefined,
    settings: settings as Obj,
    logistics: logistics as Obj,
  });
  const roles =
    (
      (settings as Obj | undefined)?.roles as
        { planned?: { role: string; perGame: number }[] } | undefined
    )?.planned ?? [];
  return {
    ok: true,
    selection,
    plan: slotPlan(gamePlan as GamePlan, capacity, roles),
    summary: {
      primaryCode: definition.code,
      baseCode: base?.formatCode ?? singleBase ?? null,
      modifierCodes: modifiers.map((m) => m.formatCode),
      families: [...families].sort(),
      customLabel:
        (
          (settings as Obj | undefined)?.custom as
            { label?: string } | undefined
        )?.label ?? null,
    },
  };
}

function checkGamePlan(
  c: Checker,
  value: unknown,
  path: string,
  layouts: LayoutRules[],
  fields: Set<HostField>,
  capacity: number,
): GamePlan | undefined {
  const o = c.object(value, path, [
    'mode',
    'structure',
    'playersPerGame',
    'teamSize',
    'teamCount',
    'groupCount',
    'matchesPerTeamPairing',
    'matchStructure',
  ]);
  if (!o) return undefined;
  const mode = c.oneOf(o.mode, `${path}.mode`, GAME_MODES);
  const structure = c.oneOf(o.structure, `${path}.structure`, STRUCTURES);
  const plan: GamePlan = clean({
    mode: mode as GameMode,
    structure: structure as Structure,
    playersPerGame: c.int(
      o.playersPerGame,
      `${path}.playersPerGame`,
      1,
      MAX_CAPACITY,
      false,
    ),
    teamSize: c.int(o.teamSize, `${path}.teamSize`, 1, 8, false),
    teamCount: c.int(o.teamCount, `${path}.teamCount`, 2, 8, false),
    groupCount: c.int(o.groupCount, `${path}.groupCount`, 1, 8, false),
    matchesPerTeamPairing: c.int(
      o.matchesPerTeamPairing,
      `${path}.matchesPerTeamPairing`,
      1,
      8,
      false,
    ),
    matchStructure: c.oneOf(
      o.matchStructure,
      `${path}.matchStructure`,
      MATCH_STRUCTURES,
      false,
    ),
  });
  if (!mode || !structure) return plan;

  for (const layout of layouts) {
    if (!layout.modes.includes(mode)) c.fail(`${path}.mode`, 'notSupported');
    if (!layout.structures.includes(structure))
      c.fail(`${path}.structure`, 'notSupported');
    if (
      layout.playersPerGame !== undefined &&
      plan.playersPerGame !== undefined &&
      plan.playersPerGame !== layout.playersPerGame
    )
      c.fail(`${path}.playersPerGame`, 'mismatch');
    if (
      layout.teamSize !== undefined &&
      plan.teamSize !== undefined &&
      plan.teamSize !== layout.teamSize
    )
      c.fail(`${path}.teamSize`, 'mismatch');
    // A profile that fixes the per-game size or team size applies it.
    if (layout.playersPerGame !== undefined)
      plan.playersPerGame ??= layout.playersPerGame;
    if (layout.teamSize !== undefined) plan.teamSize ??= layout.teamSize;
  }
  const solo = layouts.every((l) => l.allowsSolo);
  if (capacity < 2 && !solo) c.fail('capacity', 'soloNotAllowed');

  const teamed =
    structure === 'teams' || mode === 'team-match' || fields.has('teams');
  if (teamed && plan.teamSize === undefined)
    c.fail(`${path}.teamSize`, 'required');
  if (structure === 'duel') {
    if (plan.playersPerGame !== undefined && plan.playersPerGame !== 2)
      c.fail(`${path}.playersPerGame`, 'mismatch');
    plan.playersPerGame ??= 2;
  }

  switch (mode) {
    case 'single-game': {
      if (teamed && plan.teamSize !== undefined) {
        plan.teamCount ??=
          plan.playersPerGame !== undefined
            ? plan.playersPerGame / plan.teamSize
            : undefined;
        if (
          plan.teamCount === undefined ||
          !Number.isInteger(plan.teamCount) ||
          plan.teamCount < 2
        )
          c.fail(`${path}.teamCount`, 'required');
        else plan.playersPerGame ??= plan.teamCount * plan.teamSize;
      }
      plan.playersPerGame ??= capacity;
      if (plan.playersPerGame !== capacity)
        c.fail('capacity', 'mismatchGamePlan');
      break;
    }
    case 'multiple-pods': {
      if (plan.playersPerGame === undefined)
        c.fail(`${path}.playersPerGame`, 'required');
      if (plan.groupCount === undefined || plan.groupCount < 2)
        c.fail(`${path}.groupCount`, 'required');
      if (
        teamed &&
        plan.teamSize !== undefined &&
        plan.playersPerGame !== undefined
      ) {
        if (plan.playersPerGame % plan.teamSize !== 0)
          c.fail(`${path}.teamSize`, 'mismatch');
        else plan.teamCount ??= plan.playersPerGame / plan.teamSize;
      }
      if (
        plan.playersPerGame !== undefined &&
        plan.groupCount !== undefined &&
        plan.playersPerGame * plan.groupCount !== capacity
      )
        c.fail('capacity', 'mismatchGamePlan');
      break;
    }
    case 'duel-rotation': {
      if (capacity < 2) c.fail('capacity', 'mismatchGamePlan');
      break;
    }
    case 'team-match': {
      if (plan.teamCount === undefined) c.fail(`${path}.teamCount`, 'required');
      plan.matchStructure ??= 'duel';
      plan.matchesPerTeamPairing ??= plan.teamSize;
      if (
        plan.teamSize !== undefined &&
        plan.teamCount !== undefined &&
        plan.teamSize * plan.teamCount !== capacity
      )
        c.fail('capacity', 'mismatchGamePlan');
      break;
    }
  }
  return plan;
}

function slotPlan(
  plan: GamePlan,
  capacity: number,
  roles: { role: string; perGame: number }[],
): SlotPlan {
  const teams = () =>
    plan.teamSize && plan.teamCount && plan.structure !== 'duel'
      ? Array.from({ length: plan.teamCount }, (_, i) => ({
          index: i + 1,
          size: plan.teamSize as number,
        }))
      : [];
  if (plan.mode === 'multiple-pods') {
    const size = plan.playersPerGame as number;
    return {
      groups: Array.from({ length: plan.groupCount as number }, (_, i) => ({
        index: i + 1,
        size,
        teams: teams(),
        roles,
      })),
    };
  }
  return { groups: [{ index: 1, size: capacity, teams: teams(), roles }] };
}

function allowedKeys(
  table: Record<string, HostField | 'any'>,
  fields: Set<HostField>,
): string[] {
  return Object.entries(table)
    .filter(([, f]) => f === 'any' || fields.has(f))
    .map(([k]) => k);
}

function checkSettings(
  c: Checker,
  value: unknown,
  path: string,
  fields: Set<HostField>,
  profile: RulesProfile,
  revision: string,
): Obj | undefined {
  const o =
    value === undefined
      ? {}
      : c.object(value, path, allowedKeys(SETTINGS_FIELD, fields));
  if (!o) return undefined;
  const out: Obj = {};
  const block = (key: string, keys: string[], required: boolean) => {
    const v = o[key];
    if (v === undefined) {
      if (required) c.fail(`${path}.${key}`, 'required');
      return null;
    }
    return c.object(v, `${path}.${key}`, keys);
  };

  if (fields.has('pool-reference')) {
    // Current means the latest reviewed reference when the host confirms.
    const b = block('pool', ['reference', 'asOf', 'label'], false) ?? {
      reference: 'current',
    };
    const ref = c.oneOf(b.reference, `${path}.pool.reference`, POOL_REFERENCE);
    out.pool = clean({
      reference: ref,
      asOf: c.date(b.asOf, `${path}.pool.asOf`, ref === 'frozen'),
      label: c.text(b.label, `${path}.pool.label`, 2, 200, { required: false }),
    });
  }
  if (fields.has('commander') || fields.has('bracket')) {
    const b = block(
      'commander',
      ['rulesNote', 'bracketRevision', 'targetBracket'],
      fields.has('commander'),
    );
    if (b) {
      const target = fields.has('bracket')
        ? c.int(b.targetBracket, `${path}.commander.targetBracket`, 1, 5, false)
        : undefined;
      if (
        !fields.has('bracket') &&
        (b.targetBracket !== undefined || b.bracketRevision !== undefined)
      )
        c.fail(`${path}.commander.targetBracket`, 'notAllowed');
      if (target !== undefined && b.bracketRevision !== revision)
        c.fail(`${path}.commander.bracketRevision`, 'notCurrent');
      out.commander = clean({
        rulesNote: c.text(b.rulesNote, `${path}.commander.rulesNote`, 2, 500, {
          required: false,
          multiline: true,
        }),
        bracketRevision: target !== undefined ? revision : undefined,
        targetBracket: target,
      });
    }
  }
  if (fields.has('points')) {
    const b = block('points', ['reference', 'budget'], true);
    if (b)
      out.points = clean({
        reference: c.text(b.reference, `${path}.points.reference`, 2, 200),
        budget: c.int(b.budget, `${path}.points.budget`, 1, 1000, false),
      });
  }
  if (fields.has('materials')) {
    const b = block('limited', ['materials', 'buildMinutes'], true);
    if (b) {
      const list = b.materials;
      const materials: Obj[] = [];
      if (!Array.isArray(list) || list.length < 1 || list.length > 10) {
        c.fail(`${path}.limited.materials`, 'items');
      } else {
        list.forEach((m, i) => {
          const mp = `${path}.limited.materials[${i}]`;
          const mo = c.object(m, mp, [
            'productLabel',
            'itemUnit',
            'quantity',
            'allocation',
          ]);
          if (!mo) return;
          materials.push(
            clean({
              productLabel: c.text(
                mo.productLabel,
                `${mp}.productLabel`,
                2,
                80,
              ),
              itemUnit: c.oneOf(mo.itemUnit, `${mp}.itemUnit`, UNITS),
              quantity: c.int(mo.quantity, `${mp}.quantity`, 1, 200),
              allocation: c.oneOf(
                mo.allocation,
                `${mp}.allocation`,
                ALLOCATION,
              ),
            }),
          );
        });
      }
      out.limited = clean({
        materials,
        buildMinutes: c.int(
          b.buildMinutes,
          `${path}.limited.buildMinutes`,
          0,
          240,
          false,
        ),
      });
    }
  }
  if (fields.has('cube')) {
    const b = block(
      'cube',
      ['label', 'reference', 'description', 'pickMethod', 'returnPolicy'],
      true,
    );
    if (b)
      out.cube = clean({
        label: c.text(b.label, `${path}.cube.label`, 2, 80),
        reference: c.text(b.reference, `${path}.cube.reference`, 2, 200, {
          required: false,
        }),
        description: c.text(b.description, `${path}.cube.description`, 2, 500, {
          required: false,
          multiline: true,
        }),
        pickMethod: c.text(b.pickMethod, `${path}.cube.pickMethod`, 2, 200, {
          required: false,
        }),
        returnPolicy: c.oneOf(
          b.returnPolicy,
          `${path}.cube.returnPolicy`,
          RETURN,
        ),
      });
  }
  if (fields.has('shared-pool')) {
    const b = block('sharedPool', ['description', 'returnPolicy'], true);
    if (b)
      out.sharedPool = clean({
        description: c.text(
          b.description,
          `${path}.sharedPool.description`,
          2,
          500,
          { multiline: true },
        ),
        returnPolicy: c.oneOf(
          b.returnPolicy,
          `${path}.sharedPool.returnPolicy`,
          RETURN,
        ),
      });
  }
  if (fields.has('roles')) {
    const b = block('roles', ['planned', 'provider'], true);
    if (b) {
      const planned: { role: string; perGame: number }[] = [];
      if (
        !Array.isArray(b.planned) ||
        b.planned.length < 1 ||
        b.planned.length > 8
      ) {
        c.fail(`${path}.roles.planned`, 'items');
      } else {
        b.planned.forEach((r, i) => {
          const rp = `${path}.roles.planned[${i}]`;
          const ro = c.object(r, rp, ['role', 'perGame']);
          if (!ro) return;
          const role = c.text(ro.role, `${rp}.role`, 2, 40);
          const perGame = c.int(ro.perGame, `${rp}.perGame`, 1, 4);
          if (
            role &&
            planned.some((x) => x.role.toLowerCase() === role.toLowerCase())
          )
            c.fail(`${rp}.role`, 'duplicate');
          else if (role && perGame) planned.push({ role, perGame });
        });
      }
      out.roles = clean({
        planned,
        provider: c.oneOf(
          b.provider,
          `${path}.roles.provider`,
          PROVIDER,
          false,
        ),
      });
    }
  }
  for (const [field, key] of [
    ['planar-deck', 'planarDeck'],
    ['scheme-deck', 'schemeDeck'],
    ['vanguard', 'vanguard'],
  ] as const) {
    if (!fields.has(field)) continue;
    const b = block(key, ['provider', 'notes'], true);
    if (b)
      out[key] = clean({
        provider: c.oneOf(b.provider, `${path}.${key}.provider`, PROVIDER),
        notes: c.text(b.notes, `${path}.${key}.notes`, 2, 500, {
          required: false,
          multiline: true,
        }),
      });
  }
  if (fields.has('digital-client')) {
    const b = block('digital', ['client', 'clientName', 'availability'], true);
    if (b) {
      const clients = profile.clients ?? ['arena', 'mtgo', 'host-declared'];
      const client = c.oneOf(b.client, `${path}.digital.client`, clients);
      out.digital = clean({
        client,
        clientName: c.text(b.clientName, `${path}.digital.clientName`, 2, 80, {
          required: client === 'host-declared',
        }),
        availability: c.oneOf(
          b.availability,
          `${path}.digital.availability`,
          AVAILABILITY,
        ),
      });
      if (client !== 'host-declared' && b.clientName !== undefined)
        c.fail(`${path}.digital.clientName`, 'notAllowed');
    }
  }
  if (fields.has('rules-authority')) {
    const b = block('rules', ['authority', 'reference'], true);
    if (b)
      out.rules = clean({
        authority: c.text(b.authority, `${path}.rules.authority`, 2, 200),
        reference: c.text(b.reference, `${path}.rules.reference`, 2, 200, {
          required: false,
        }),
      });
  }
  if (fields.has('custom-label')) {
    const b = block('custom', ['label'], true);
    if (b)
      out.custom = { label: c.text(b.label, `${path}.custom.label`, 2, 80) };
  }
  if (fields.has('historical-cutoff')) {
    const b = block('historical', ['cutoffDate', 'cutoffLabel'], true);
    if (b) {
      if (b.cutoffDate === undefined && b.cutoffLabel === undefined)
        c.fail(`${path}.historical`, 'required');
      out.historical = clean({
        cutoffDate: c.date(
          b.cutoffDate,
          `${path}.historical.cutoffDate`,
          false,
        ),
        cutoffLabel: c.text(
          b.cutoffLabel,
          `${path}.historical.cutoffLabel`,
          2,
          80,
          { required: false },
        ),
      });
    }
  }
  if (fields.has('layout-notes'))
    out.layoutNotes = c.text(o.layoutNotes, `${path}.layoutNotes`, 2, 500, {
      multiline: true,
    });
  out.houseRules = c.text(o.houseRules, `${path}.houseRules`, 2, 2000, {
    required: false,
    multiline: true,
  });
  return clean(out);
}

function checkLogistics(
  c: Checker,
  value: unknown,
  path: string,
  fields: Set<HostField>,
): Obj | undefined {
  const o =
    value === undefined
      ? {}
      : c.object(value, path, allowedKeys(LOGISTICS_FIELD, fields));
  if (!o) return undefined;
  const out: Obj = {};
  if (fields.has('proxy-policy')) {
    out.deckSupply = c.oneOf(o.deckSupply, `${path}.deckSupply`, SUPPLY);
    out.proxyPolicy = c.oneOf(o.proxyPolicy, `${path}.proxyPolicy`, PROXY);
  }
  if (fields.has('materials')) {
    out.productSupply = c.oneOf(
      o.productSupply,
      `${path}.productSupply`,
      SUPPLY,
    );
    out.basicLands = c.oneOf(o.basicLands, `${path}.basicLands`, LANDS);
    out.poolOwnership = c.oneOf(
      o.poolOwnership,
      `${path}.poolOwnership`,
      OWNERSHIP,
    );
  }
  if (fields.has('devices')) {
    out.devices = c.oneOf(o.devices, `${path}.devices`, SUPPLY);
    out.networkAvailable = c.bool(
      o.networkAvailable,
      `${path}.networkAvailable`,
    );
    out.powerAvailable = c.bool(o.powerAvailable, `${path}.powerAvailable`);
  }
  out.notes = c.text(o.notes, `${path}.notes`, 2, 500, {
    required: false,
    multiline: true,
  });
  return clean(out);
}
