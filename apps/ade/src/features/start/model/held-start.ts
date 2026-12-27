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
import type { StartFailure } from "./store";

/** What the start card's draft is stored under. */
export const START_CARD = "start";

/** The code of a start the app's end cut off: the core may have created its work. */
export const START_INTERRUPTED = "start_interrupted";

/**
 * Which starts are on their way, with spaces between, and what warns that the work of the card's
 * draft may exist, until the person acts on it: `WARNING` alone for a start the app's end cut off,
 * and with the code after it for one that got no answer.
 */
const GOING = `${START_CARD}\u0000going`;
const WARNING = "-";
const warns = (id: string) => id.startsWith(WARNING);

/** Whether a card with this failure says that the work of its draft may already exist. */
export const warnsOfWork = (error: StartFailure | null): boolean =>
  error?.unconfirmed === true || error?.code === START_INTERRUPTED;

/** Which starts failed while another view showed, one a line (`failed-starts.ts`). */
export const FAILED = `${START_CARD}\u0000failed`;

export const placeOf = (id: string) => `${GOING}\u0000${id}`;
/**
 * The characters `GOING` always takes, room for some 20 starts or a warning's code, so that naming
 * one never needs room a full storage does not have: the warning would be lost without a word.
 */
const GOING_ROOM = 80;
export const going = (drafts: Drafts) => drafts.read(GOING).split(" ").filter(Boolean);
export const setGoing = (drafts: Drafts, ids: readonly string[]) =>
  drafts.write(GOING, ids.join(" ").padEnd(GOING_ROOM));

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
 * written since. Answers why the card's work may exist, also when the person has not acted on an
 * earlier warning yet, or null when nothing says so.
 */
export function bringBackStarts(drafts: Drafts): StartFailure | null {
  if (drafts.read(GOING) === "") setGoing(drafts, []);
  const ids = going(drafts);
  const cutOff = ids.filter((id) => !warns(id)).map(placeOf);
  const warning = ids.find(warns);
  const code = warning?.slice(WARNING.length) ?? "";
  if (cutOff.length === 0 && code !== "") return { code, stage: null, unconfirmed: true };
  const interrupted = { code: START_INTERRUPTED, stage: null };
  const keys = [...cutOff, START_CARD];
  // What a save that came late brought back, and the person has sent since, is not cut off.
  if (ids.length === 0 || (warning === undefined && !keys.some((key) => holds(drafts, key))))
    return null;
  const words = joinedWords(keys.map((key) => drafts.read(key)));
  const images = new Set(keys.flatMap((key) => recordedImages(drafts, key)));
  const files = new Map(
    keys.flatMap((key) => recordedFiles(drafts, key)).map((file) => [file.path, file]),
  );
  record(drafts, START_CARD, words, [...images], [...files.values()]);
  for (const key of cutOff) record(drafts, key, "", [], []);
  // The starts are named until they hold nothing, which a full storage may put off.
  if (drafts.save()) {
    setGoing(drafts, [WARNING]);
    drafts.save();
  }
  return interrupted;
}

/** The card's failure, or its end: stores the warning of one that got no answer, and no other. */
export function keepWarning(drafts: Drafts, error: StartFailure | null): void {
  const ids = going(drafts);
  const warning = error?.unconfirmed === true ? [`${WARNING}${error.code}`] : [];
  const next = [...ids.filter((id) => !warns(id)), ...warning];
  if (next.join() === ids.join()) return;
  setGoing(drafts, next);
  drafts.save();
}
