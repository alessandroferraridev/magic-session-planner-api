import {
  CLIENTS,
  DEFINITION_KINDS,
  FAMILIES,
  GAME_MODES,
  HOST_FIELDS,
  LIFECYCLES,
  MEDIA,
  PLAY_INTENTS,
  REVIEW_STATUSES,
  STRUCTURES,
  type AliasEntry,
  type FormatCatalogue,
  type FormatDefinition,
  type GameMode,
  type Medium,
  type PlayIntent,
  type RulesProfile,
  type Structure,
} from './types.js';

const CODE_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REVISION_PATTERN = /^\d{4}-\d{2}-\d{2}\.\d+$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const OFFICIAL_HUB_SIZE = 26;

const has = <T extends string>(list: readonly T[], value: unknown): boolean =>
  (list as readonly unknown[]).includes(value);

/**
 * Structural contract of the catalogue. Returns every violation so a
 * catalogue change fails CI with a complete list, never a silent default.
 */
export function validateCatalogue(catalogue: FormatCatalogue): string[] {
  const problems: string[] = [];
  const codes = new Map<string, FormatDefinition>();
  const profileCodes = new Set<string>();

  if (!REVISION_PATTERN.test(catalogue.revision)) {
    problems.push(
      `revision "${catalogue.revision}" must look like YYYY-MM-DD.N`,
    );
  }

  for (const d of catalogue.definitions) {
    const at = `definition ${d.code}`;
    if (!CODE_PATTERN.test(d.code)) problems.push(`${at}: invalid code`);
    if (codes.has(d.code)) problems.push(`${at}: duplicate code`);
    codes.set(d.code, d);
    if (!has(DEFINITION_KINDS, d.kind)) problems.push(`${at}: unknown kind`);
    if (!has(LIFECYCLES, d.lifecycle))
      problems.push(`${at}: unknown lifecycle`);
    if (!d.label.en.trim() || !d.label.it.trim())
      problems.push(`${at}: missing en/it label`);
    if (d.families.length === 0) problems.push(`${at}: no family`);
    for (const f of d.families)
      if (!has(FAMILIES, f)) problems.push(`${at}: unknown family ${f}`);
    if (d.profiles.length === 0) problems.push(`${at}: no rules profile`);
    if (d.scheduledReview && !ISO_DATE.test(d.scheduledReview.date)) {
      problems.push(`${at}: scheduled review date must be ISO`);
    }
    for (const p of d.profiles) {
      if (profileCodes.has(p.code))
        problems.push(`profile ${p.code}: duplicate code`);
      profileCodes.add(p.code);
      problems.push(...validateProfile(d, p));
    }
  }

  for (const d of catalogue.definitions) {
    for (const base of d.baseCodes ?? []) {
      if (!codes.has(base))
        problems.push(`definition ${d.code}: unknown base ${base}`);
      if (base === d.code)
        problems.push(`definition ${d.code}: depends on itself`);
    }
  }

  const aliasKeys = new Set<string>();
  for (const a of catalogue.aliases) {
    const key = normalizeSearchText(a.alias);
    if (aliasKeys.has(key)) problems.push(`alias "${a.alias}": duplicate`);
    aliasKeys.add(key);
    if (a.targets.length === 0) problems.push(`alias "${a.alias}": no target`);
    for (const target of a.targets) {
      if (!codes.has(target))
        problems.push(`alias "${a.alias}": unknown target ${target}`);
    }
    if (a.suggestedIntent && !has(PLAY_INTENTS, a.suggestedIntent)) {
      problems.push(`alias "${a.alias}": unknown intent`);
    }
  }

  if (catalogue.officialHub.length !== OFFICIAL_HUB_SIZE) {
    problems.push(
      `official hub must list ${OFFICIAL_HUB_SIZE} labels, found ${catalogue.officialHub.length}`,
    );
  }
  const hubLabels = new Set<string>();
  for (const h of catalogue.officialHub) {
    if (hubLabels.has(h.label))
      problems.push(`hub "${h.label}": duplicate label`);
    hubLabels.add(h.label);
    if (h.codes.length === 0)
      problems.push(`hub "${h.label}": no organizing entry`);
    for (const c of h.codes)
      if (!codes.has(c)) problems.push(`hub "${h.label}": unknown code ${c}`);
  }

  return problems;
}

function validateProfile(d: FormatDefinition, p: RulesProfile): string[] {
  const at = `profile ${p.code}`;
  const out: string[] = [];
  if (!CODE_PATTERN.test(p.code)) out.push(`${at}: invalid code`);
  if (!has(REVIEW_STATUSES, p.reviewStatus))
    out.push(`${at}: unknown review status`);
  if (!p.label.en.trim() || !p.label.it.trim())
    out.push(`${at}: missing en/it label`);
  if (p.media.length === 0) out.push(`${at}: no medium`);
  for (const m of p.media)
    if (!has(MEDIA, m)) out.push(`${at}: unknown medium ${m}`);
  for (const c of p.clients ?? [])
    if (!has(CLIENTS, c)) out.push(`${at}: unknown client ${c}`);
  for (const f of p.hostFields)
    if (!has(HOST_FIELDS, f)) out.push(`${at}: unknown host field ${f}`);
  if (p.layout.modes.length === 0 || p.layout.structures.length === 0)
    out.push(`${at}: empty layout`);
  for (const m of p.layout.modes)
    if (!has(GAME_MODES, m)) out.push(`${at}: unknown mode ${m}`);
  for (const s of p.layout.structures)
    if (!has(STRUCTURES, s)) out.push(`${at}: unknown structure ${s}`);

  // Provenance: a reviewed summary must cite a checked source.
  if (
    p.reviewStatus === 'reviewed-summary' ||
    p.reviewStatus === 'historical'
  ) {
    if (!p.source?.url) out.push(`${at}: reviewed profile without source URL`);
    if (!p.checkedAt || !ISO_DATE.test(p.checkedAt))
      out.push(`${at}: reviewed profile without checkedAt`);
  } else if (p.checkedAt) {
    out.push(`${at}: checkedAt set on an unverified profile`);
  }
  if (p.reviewStatus === 'needs-review' && !p.source)
    out.push(`${at}: needs-review without a source to review`);

  // Host-declared rules never carry invented numeric guidance.
  if (p.reviewStatus === 'host-declared') {
    if (!p.hostFields.includes('rules-authority'))
      out.push(`${at}: host-declared without rules-authority field`);
    const { mainDeckMin, deckSizeExact, startingLife, pointsBudget } =
      p.guidance;
    if (
      [mainDeckMin, deckSizeExact, startingLife, pointsBudget].some(
        (v) => v !== undefined,
      )
    ) {
      out.push(
        `${at}: host-declared profile must not guess deck/life/points guidance`,
      );
    }
  }

  // Device play needs an explicit client; digital-only definitions are never paper.
  if (p.media.includes('device-play') && !p.clients?.length)
    out.push(`${at}: device-play without client`);
  if (!p.media.includes('device-play') && p.clients?.length)
    out.push(`${at}: clients without device-play`);
  if (d.families.includes('digital') && p.media.includes('paper'))
    out.push(`${at}: digital format offered on paper`);

  // One-seat sessions only for declared solo/cooperative/custom layouts.
  if (
    p.layout.allowsSolo &&
    !d.families.some((f) => f === 'cooperative' || f === 'custom')
  ) {
    out.push(`${at}: solo allowed outside cooperative/custom`);
  }
  if (
    p.layout.playersPerGame !== undefined &&
    (p.layout.playersPerGame < 2 || p.layout.playersPerGame > 16)
  ) {
    out.push(`${at}: playersPerGame outside 2-16`);
  }
  if (
    p.layout.teamSize !== undefined &&
    !p.layout.structures.includes('teams')
  ) {
    out.push(`${at}: teamSize without team structure`);
  }
  if (d.kind === 'modifier-recipe' && d.baseCodes === undefined)
    out.push(`${at}: recipe without base codes`);
  if (
    d.baseCodes &&
    d.baseCodes.length !== 1 &&
    !p.hostFields.includes('base-format')
  ) {
    out.push(`${at}: open recipe must ask for its base format`);
  }
  return out;
}

/** Case, width, diacritics and punctuation-insensitive search key. */
export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export type AliasResolution =
  | { kind: 'exact'; code: string; suggestedIntent?: PlayIntent; note?: string }
  | { kind: 'choice'; codes: readonly string[]; note?: string }
  | { kind: 'none' };

/**
 * Resolves a search term to a canonical code. Ambiguous names (Brawl,
 * Highlander, Commander 1v1, ...) require an explicit choice; they are
 * never collapsed to one rules authority.
 */
export function resolveFormatName(
  catalogue: FormatCatalogue,
  query: string,
): AliasResolution {
  const key = normalizeSearchText(query);
  if (!key) return { kind: 'none' };

  const alias: AliasEntry | undefined = catalogue.aliases.find(
    (a) => normalizeSearchText(a.alias) === key,
  );
  if (alias) {
    const [only] = alias.targets;
    if (alias.targets.length === 1 && only) {
      return {
        kind: 'exact',
        code: only,
        ...(alias.suggestedIntent
          ? { suggestedIntent: alias.suggestedIntent }
          : {}),
        ...(alias.note ? { note: alias.note } : {}),
      };
    }
    return {
      kind: 'choice',
      codes: alias.targets,
      ...(alias.note ? { note: alias.note } : {}),
    };
  }

  const matches = catalogue.definitions.filter(
    (d) =>
      normalizeSearchText(d.code) === key ||
      normalizeSearchText(d.label.en) === key ||
      normalizeSearchText(d.label.it) === key,
  );
  const [first] = matches;
  if (matches.length === 1 && first) return { kind: 'exact', code: first.code };
  if (matches.length > 1)
    return { kind: 'choice', codes: matches.map((d) => d.code) };
  return { kind: 'none' };
}

/** Subset of a session's formatSelection checked against the catalogue. */
export interface FormatSelectionInput {
  formatCode: string;
  formatRevision: string;
  profileCode: string;
  schemaVersion: number;
  medium: Medium;
  playIntent: PlayIntent;
  gamePlan: {
    mode: GameMode;
    structure: Structure;
    playersPerGame?: number;
    teamSize?: number;
  };
}

/**
 * Catalogue-level compatibility of a selection (codes, revision, medium and
 * layout). Typed settings validation per host field arrives with session
 * hosting (roadmap step 3).
 */
export function checkSelection(
  catalogue: FormatCatalogue,
  selection: FormatSelectionInput,
): string[] {
  const problems: string[] = [];
  if (selection.formatRevision !== catalogue.revision)
    problems.push('UNKNOWN_FORMAT_REVISION');
  if (selection.schemaVersion !== catalogue.schemaVersion)
    problems.push('UNSUPPORTED_SCHEMA_VERSION');
  const definition = catalogue.definitions.find(
    (d) => d.code === selection.formatCode,
  );
  if (!definition) return [...problems, 'UNKNOWN_FORMAT'];
  const profile = definition.profiles.find(
    (p) => p.code === selection.profileCode,
  );
  if (!profile) return [...problems, 'PROFILE_NOT_IN_FORMAT'];
  if (!profile.media.includes(selection.medium))
    problems.push('MEDIUM_NOT_SUPPORTED');
  if (!has(PLAY_INTENTS, selection.playIntent))
    problems.push('UNKNOWN_PLAY_INTENT');
  const { layout } = profile;
  if (!layout.modes.includes(selection.gamePlan.mode))
    problems.push('GAME_MODE_NOT_SUPPORTED');
  if (!layout.structures.includes(selection.gamePlan.structure))
    problems.push('STRUCTURE_NOT_SUPPORTED');
  if (
    layout.playersPerGame !== undefined &&
    selection.gamePlan.playersPerGame !== undefined &&
    selection.gamePlan.playersPerGame !== layout.playersPerGame
  ) {
    problems.push('PLAYERS_PER_GAME_MISMATCH');
  }
  if (
    layout.teamSize !== undefined &&
    selection.gamePlan.teamSize !== undefined &&
    selection.gamePlan.teamSize !== layout.teamSize
  ) {
    problems.push('TEAM_SIZE_MISMATCH');
  }
  if (definition.lifecycle === 'retired') problems.push('FORMAT_RETIRED');
  return problems;
}
