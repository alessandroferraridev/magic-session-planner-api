/**
 * Version-controlled format catalogue types (formats.md). These are
 * non-personal, declarative data: no executable rules, no remote schemas.
 */

export const DEFINITION_KINDS = [
  'base',
  'preparation-recipe',
  'modifier-recipe',
  'community',
  'historical',
  'custom',
] as const;
export type DefinitionKind = (typeof DEFINITION_KINDS)[number];

export const FAMILIES = [
  'constructed',
  'commander',
  'limited',
  'cube',
  'multiplayer',
  'teams',
  'asymmetric',
  'cooperative',
  'community',
  'historical',
  'highlander',
  'digital',
  'custom',
] as const;
export type Family = (typeof FAMILIES)[number];

export const MEDIA = ['paper', 'device-play'] as const;
export type Medium = (typeof MEDIA)[number];

export const CLIENTS = ['arena', 'mtgo', 'host-declared'] as const;
export type Client = (typeof CLIENTS)[number];

export const PLAY_INTENTS = [
  'learning',
  'casual',
  'tuned',
  'competitive',
] as const;
export type PlayIntent = (typeof PLAY_INTENTS)[number];

export const GAME_MODES = [
  'single-game',
  'multiple-pods',
  'duel-rotation',
  'team-match',
] as const;
export type GameMode = (typeof GAME_MODES)[number];

export const STRUCTURES = [
  'duel',
  'free-for-all',
  'teams',
  'asymmetric',
  'cooperative',
] as const;
export type Structure = (typeof STRUCTURES)[number];

export const REVIEW_STATUSES = [
  'reviewed-summary',
  'host-declared',
  'historical',
  'needs-review',
] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const LIFECYCLES = ['active', 'historical', 'retired'] as const;
export type Lifecycle = (typeof LIFECYCLES)[number];

/**
 * Conditional field groups a host must complete for a profile. The server
 * validator (step 3) maps each to typed, bounded fields.
 */
export const HOST_FIELDS = [
  'pool-reference',
  'proxy-policy',
  'commander',
  'bracket',
  'points',
  'materials',
  'cube',
  'shared-pool',
  'base-format',
  'teams',
  'roles',
  'planar-deck',
  'scheme-deck',
  'vanguard',
  'digital-client',
  'devices',
  'rules-authority',
  'custom-label',
  'historical-cutoff',
  'layout-notes',
] as const;
export type HostField = (typeof HOST_FIELDS)[number];

export interface LocalizedText {
  readonly en: string;
  readonly it: string;
}

export interface SourceReference {
  readonly authority: string;
  readonly url?: string;
}

/**
 * Concise guidance only. A missing value means "unknown: the host declares
 * it", never a guessed default.
 */
export interface ProfileGuidance {
  readonly mainDeckMin?: number;
  readonly deckSizeExact?: number;
  readonly singleton?: boolean;
  readonly commander?: 'required' | 'none';
  readonly startingLife?: number;
  readonly pointsBudget?: number;
  readonly restrictedList?: boolean;
}

export interface LayoutRules {
  readonly modes: readonly GameMode[];
  readonly structures: readonly Structure[];
  /** Humans in one game, when the profile fixes it (e.g. 2HG = 4). */
  readonly playersPerGame?: number;
  readonly teamSize?: number;
  /** One human seat is allowed only for declared solo/cooperative/custom layouts. */
  readonly allowsSolo: boolean;
}

export interface RulesProfile {
  readonly code: string;
  readonly label: LocalizedText;
  readonly reviewStatus: ReviewStatus;
  /** ISO date the source was checked; absent when not verified. */
  readonly checkedAt?: string;
  readonly source?: SourceReference;
  readonly media: readonly Medium[];
  readonly clients?: readonly Client[];
  readonly guidance: ProfileGuidance;
  readonly layout: LayoutRules;
  readonly hostFields: readonly HostField[];
}

export interface ScheduledReview {
  readonly date: string;
  readonly note: string;
}

export interface FormatDefinition {
  readonly code: string;
  readonly kind: DefinitionKind;
  readonly label: LocalizedText;
  readonly families: readonly Family[];
  readonly lifecycle: Lifecycle;
  readonly scheduledReview?: ScheduledReview;
  /** For recipes that combine with a pool: the allowed base formats ([] = any). */
  readonly baseCodes?: readonly string[];
  readonly profiles: readonly RulesProfile[];
}

export interface AliasEntry {
  readonly alias: string;
  /** One target resolves directly; several require an explicit choice. */
  readonly targets: readonly string[];
  readonly suggestedIntent?: PlayIntent;
  readonly note?: string;
}

export interface HubCoverage {
  readonly label: string;
  readonly codes: readonly string[];
}

export interface FormatCatalogue {
  readonly revision: string;
  readonly schemaVersion: number;
  readonly definitions: readonly FormatDefinition[];
  readonly aliases: readonly AliasEntry[];
  readonly officialHub: readonly HubCoverage[];
}
