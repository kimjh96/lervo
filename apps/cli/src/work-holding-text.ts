// What holds an unapproved result, in the words of its reviewers (pli_b62c4560). A refusal and a
// call name the reviewer and its last word, not only the review record: a handed review may be with
// an agent that approved while the problem of the one before it still holds (ADR-0700).
import { type HoldingWord, type WorkParty } from "@lervo/repository-knowledge";

/** One clause for each word that holds the result. */
export function holdingText(
  holding: readonly HoldingWord[],
  nameOf: (party: WorkParty) => string,
): string[] {
  return holding.map((word) => {
    const name = nameOf(word.by);
    const review =
      word.with === null
        ? `review ${word.itemId}`
        : `review ${word.itemId}, handed on to ${nameOf(word.with)}`;
    const on = word.commit === null ? "" : ` on ${word.commit}`;
    switch (word.holds) {
      case "open":
        return `${name} has not given a verdict on ${review} yet`;
      case "problem":
        return `${name}'s last word is a problem${on} (${review}); it holds until ${name} approves this commit`;
      case "other":
        return `${name} last approved ${word.commit ?? "an earlier result"}, not this commit (${review})`;
      case "own":
        return `${name}'s word is on its own work (${review}); another reviewer must approve this commit`;
      case "gone":
        return `${name} is gone (${review}); another reviewer's approval of this commit stands for it`;
    }
  });
}
