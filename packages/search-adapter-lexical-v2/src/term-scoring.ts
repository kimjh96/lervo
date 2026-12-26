/**
 * How much one term, or the whole phrase, adds to a source's score within a branch: integer
 * arithmetic, so equal corpora give equal scores on every host. A changed value here changes
 * results, and needs a new adapter revision and scoring name.
 */
const RARITY_SCALE = 1_000_000;
/** The share a term's contribution approaches as its frequency grows, over `SATURATION_SCALE`. */
const SATURATION_LIMIT = 2_000;
const SATURATION_SCALE = 1_000;
/** The frequency at which a term reaches half its limit: a fixed part and a part per length. */
const LENGTH_NORMALIZATION_BASE = 8;
const LENGTH_NORMALIZATION_PER_AVERAGE_LENGTH = 4;
/** A term inside a longer word counts for its field's weight divided by this, at least 1. */
const INSIDE_WORD_WEIGHT_DIVISOR = 2;
/** A field that holds the whole phrase counts for its weight times this. */
const PHRASE_WEIGHT_FACTOR = 2;

/** How rare a term is among `total` sources of which `matching` hold it. */
export function inverseDocumentFrequency(total: number, matching: number): number {
  return Math.max(1, Math.floor(((total + 1) * RARITY_SCALE) / (matching + 1)));
}

/** A term's share of a source's score: its rarity times its frequency saturated by length. */
export function termContribution(
  frequency: number,
  rarity: number,
  lengthNormalization: number,
): number {
  const saturation = Math.floor((frequency * SATURATION_LIMIT) / (frequency + lengthNormalization));
  return Math.floor((rarity * saturation) / SATURATION_SCALE);
}

export function lengthNormalization(length: number, averageLength: number): number {
  return (
    LENGTH_NORMALIZATION_BASE +
    Math.floor((LENGTH_NORMALIZATION_PER_AVERAGE_LENGTH * length) / averageLength)
  );
}

export function insideWordFrequency(fieldWeight: number): number {
  return Math.max(1, Math.floor(fieldWeight / INSIDE_WORD_WEIGHT_DIVISOR));
}

export function phraseFrequency(fieldWeight: number): number {
  return fieldWeight * PHRASE_WEIGHT_FACTOR;
}
