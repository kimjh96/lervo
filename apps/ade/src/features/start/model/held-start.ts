// Work on its way to the core, stored until the core has answered (Lervo ADE sessions, "Keeping"),
// so an app that ends meanwhile puts what the person sent back into the start card.
import type { AttachedFile, Drafts } from "../../../ports";
import {
  forgetImages,
  type LentImages,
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

const placeOf = (id: string) => `${GOING}\u0000${id}`;
const going = (drafts: Drafts) => drafts.read(GOING).split("\n").filter(Boolean);
const setGoing = (drafts: Drafts, ids: readonly string[]) => drafts.write(GOING, ids.join("\n"));

/** Stores what the card or a start holds under `key`, its files last since those save at once. */
function store(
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

export interface HeldStart {
  readonly lent: LentImages;
  /** Ends the record. Its images stay stored, for whoever has recorded them since. */
  readonly release: () => void;
  /** Ends the record and forgets its images; nothing once it is released. */
  readonly forget: () => void;
}

/** Stores a start in place of the card's draft, in the press that sends it. */
export function holdStart(
  drafts: Drafts,
  start: {
    readonly id: number;
    readonly words: string;
    readonly files: readonly AttachedFile[];
    readonly lent: LentImages;
  },
): HeldStart {
  const id = String(start.id);
  const { lent } = start;
  const release = () => {
    setGoing(
      drafts,
      going(drafts).filter((other) => other !== id),
    );
    store(drafts, placeOf(id), "", [], []);
    drafts.save();
  };
  setGoing(drafts, [...going(drafts), id]);
  drafts.write(START_CARD, "");
  store(drafts, placeOf(id), start.words, lent.kept, start.files);
  drafts.save();
  return {
    lent,
    release,
    forget: () => {
      if (!going(drafts).includes(id)) return;
      release();
      forgetImages(drafts, lent.kept);
    },
  };
}

/**
 * Puts what the starts cut off by the app's end held back into the card's draft, before what was
 * written since. Answers whether there were any, also when the person has not acted on them yet.
 */
export function bringBackStarts(drafts: Drafts): boolean {
  const ids = going(drafts);
  if (ids.length === 0) return false;
  const cutOff = ids.filter((id) => id !== CUT_OFF).map(placeOf);
  const keys = [...cutOff, START_CARD];
  const words = new Set(keys.map((key) => drafts.read(key)).filter(Boolean));
  const images = new Set(keys.flatMap((key) => recordedImages(drafts, key)));
  const files = new Map(
    keys.flatMap((key) => recordedFiles(drafts, key)).map((file) => [file.path, file]),
  );
  setGoing(drafts, [CUT_OFF]);
  store(drafts, START_CARD, [...words].join("\n\n"), [...images], [...files.values()]);
  for (const key of cutOff) store(drafts, key, "", [], []);
  drafts.save();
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
