// The registry of structural reviews and what a change to it names. It needs no installed package,
// so a CI job that installs no dependency can read the registry too.
import { changedEntryPaths } from "./path-entry-list.mjs";

export const CODE_CONVENTION_REVIEWS = "scripts/code-convention-reviews.json";

/**
 * The source paths whose reviews differ between two registry texts, or null when the difference can
 * reach other paths, such as another line threshold.
 */
export function changedReviewPaths(before, after) {
  return changedEntryPaths(before, after, "reviews");
}
