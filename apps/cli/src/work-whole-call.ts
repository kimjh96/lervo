// The whole text of a call the caller's running turn was told in a shorter form (pli_c4d9db32), for
// `lervo work list <item-id>`, which that form names.
import { CommandFailure } from "./command-error-output.js";
import type { WorkOffers } from "./work-turn-offers.js";

/**
 * The text, which the turn is told by it even when only a notice named it before, or a refusal when the
 * session's turn keeps none for the record. A command that fails later can run again: the text stays.
 */
export async function wholeCallText(
  offers: Pick<WorkOffers, "readWhole">,
  sessionDigest: string,
  itemId: string,
  now: Date,
): Promise<string> {
  const text = await offers.readWhole(sessionDigest, itemId, now.toISOString());
  if (text === null)
    throw new CommandFailure(
      "work_call_not_kept",
      `Lervo keeps no more of a call for ${itemId} than this turn was told. The rest of a call is kept only until the turn it reached ends. \`lervo work list\` shows your work.`,
    );
  return text;
}
