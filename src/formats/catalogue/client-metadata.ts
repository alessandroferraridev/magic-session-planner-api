import type { FormatCatalogue } from './types.js';

/**
 * App-safe, non-personal catalogue snapshot for picker browsing and offline
 * labels. Deterministic (sorted) so a revision always produces identical
 * output; the app bundles it and refreshes only on explicit picker use.
 */
export function buildClientMetadata(catalogue: FormatCatalogue) {
  const byCode = <T extends { code: string }>(a: T, b: T) =>
    a.code.localeCompare(b.code);
  return {
    revision: catalogue.revision,
    schemaVersion: catalogue.schemaVersion,
    formats: [...catalogue.definitions].sort(byCode).map((d) => ({
      code: d.code,
      kind: d.kind,
      label: d.label,
      families: [...d.families].sort(),
      lifecycle: d.lifecycle,
      ...(d.scheduledReview ? { scheduledReview: d.scheduledReview } : {}),
      ...(d.baseCodes ? { baseCodes: [...d.baseCodes].sort() } : {}),
      profiles: [...d.profiles].sort(byCode).map((p) => ({
        code: p.code,
        label: p.label,
        reviewStatus: p.reviewStatus,
        ...(p.checkedAt ? { checkedAt: p.checkedAt } : {}),
        ...(p.source ? { source: p.source } : {}),
        media: [...p.media],
        ...(p.clients ? { clients: [...p.clients] } : {}),
        guidance: p.guidance,
        layout: p.layout,
        hostFields: [...p.hostFields],
      })),
    })),
    aliases: [...catalogue.aliases]
      .sort((a, b) => a.alias.localeCompare(b.alias))
      .map((a) => ({ ...a, targets: [...a.targets] })),
    officialHub: catalogue.officialHub.map((h) => ({
      ...h,
      codes: [...h.codes],
    })),
  };
}

export type ClientCatalogueMetadata = ReturnType<typeof buildClientMetadata>;
