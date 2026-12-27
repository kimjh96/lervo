// What the app stores of work on its way to the core (Lervo ADE sessions, "Keeping"), so one that
// ends meanwhile puts what the person sent back into the start card. `hold-start.ts` stores it.
import type { AttachedFile, Drafts } from "../../../ports";
import {
  joinedWords,
  recordedFiles,
  recordedImages,
  recordFiles,
  recordImages,
} from "../../conversation/model";

/** What the start card's draft is stored under. */
export const START_CARD = "start";

/** The code of a start the app's end cut off: the core may have created its work. */
export const START_INTERRUPTED = "start_interrupted";

/** Which starts are on their way, one a line, and `CUT_OFF` until the person acts on it. */
const GOING = `${START_CARD}\u0000going`;
const CUT_OFF = "-";

/** Which starts failed while another view showed, one a line (`failed-starts.ts`). */
export const FAILED = `${START_CARD}\u0000failed`;

export const placeOf = (id: string) => `${GOING}\u0000${id}`;
export const going = (drafts: Drafts) => drafts.read(GOING).split("\n").filter(Boolean);
export const setGoing = (drafts: Drafts, ids: readonly string[]) =>
  drafts.write(GOING, ids.join("\n"));

/** Records what the card or a start holds under `key`; the next save stores it. */
export function record(
  drafts: Drafts,
  key: string,
  words: string,
  images: readonly string[],
  files: readonly AttachedFile[],
): void {
  drafts.write(key, words);
  recordImages(drafts, key, images);
  recordFiles(drafts, key, files);
}

/** Whether the card or a start holds anything under `key`. */
export const holds = (drafts: Drafts, key: string) =>
  drafts.read(key) !== "" ||
  recordedImages(drafts, key).length > 0 ||
  recordedFiles(drafts, key).length > 0;

/**
 * Puts what the starts cut off by the app's end held back into the card's draft, before what was
 * written since. Answers whether there were any, also when the person has not acted on them yet.
 */
export function bringBackStarts(drafts: Drafts): boolean {
  const ids = going(drafts);
  const cutOff = ids.filter((id) => id !== CUT_OFF).map(placeOf);
  const keys = [...cutOff, START_CARD];
  // What a save that came late brought back, and the person has sent since, is not cut off.
  if (ids.length === 0 || (!ids.includes(CUT_OFF) && !keys.some((key) => holds(drafts, key))))
    return false;
  const words = joinedWords(keys.map((key) => drafts.read(key)));
  const images = new Set(keys.flatMap((key) => recordedImages(drafts, key)));
  const files = new Map(
    keys.flatMap((key) => recordedFiles(drafts, key)).map((file) => [file.path, file]),
  );
  record(drafts, START_CARD, words, [...images], [...files.values()]);
  for (const key of cutOff) record(drafts, key, "", [], []);
  // The starts are named until they hold nothing, which a full storage may put off.
  if (drafts.save()) {
    setGoing(drafts, [CUT_OFF]);
    drafts.save();
  }
  return true;
}

/** The person has acted on what came back. */
export function settleCutOff(drafts: Drafts): void {
  setGoing(
    drafts,
    going(drafts).filter((id) => id !== CUT_OFF),
  );
  drafts.save();
}
