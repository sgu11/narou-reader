export const jobKinds = [
  'catalog.auto-sync',
  'catalog.ingest-all',
  'catalog.metadata-refresh',
  'catalog.translate-titles',
  'glossary.generate',
  'glossary.extract',
  'glossary.refresh',
  'glossary.bootstrap',
  'glossary.regenerate',
  'glossary.spelling-review',
  'maintenance.prune',
  'translation.bulk-translate-all',
  'translation.episode',
  'translation.glossary-repair',
  'translation.semantic-audit',
  'translation.session-advance',
  'translation.session-summary',
] as const;

export type JobKind = (typeof jobKinds)[number];
