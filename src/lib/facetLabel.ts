/**
 * Facet keys are stored as camelCase identifiers ("dateAddedReported"); the
 * source panels show them as words. A few keys need more than splitting to
 * say what they mean, so they get a name of their own.
 */
const NAMES: Record<string, string> = {
  bpmAnalyzed: 'bpm (analyzed)',
  bpmAnalyzedConfidence: 'analyzed bpm confidence',
  dateAddedReported: 'date added (Apple Music)',
  dateAddedOrigin: 'date added from',
  sourceDiscogsReleaseId: 'discogs release id',
  discogsPosition: 'position',
};

export function facetLabel(key: string): string {
  return NAMES[key] ?? key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
}
