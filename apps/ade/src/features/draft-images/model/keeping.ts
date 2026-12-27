// Which unsent images stay when they take too much room (Lervo ADE sessions, "Keeping").
import type { GivesUpImages } from "../../../ports";

/** Base64 characters kept at most over all drafts, which is room for 50 of the largest images. */
const MAX_CHARACTERS = 12_000_000;

/** The drafts written longest ago give up their images until the rest fit, never the one just written. */
export const oldestGiveUp =
  (maxCharacters = MAX_CHARACTERS): GivesUpImages =>
  (kept, written) => {
    let total = kept.reduce((sum, { characters }) => sum + characters, 0);
    const givenUp: string[] = [];
    for (const { key, characters } of [...kept].sort((a, b) => a.writtenAt - b.writtenAt)) {
      if (total <= maxCharacters) break;
      if (key === written) continue;
      givenUp.push(key);
      total -= characters;
    }
    return givenUp;
  };
