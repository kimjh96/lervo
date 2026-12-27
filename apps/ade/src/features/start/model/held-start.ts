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

/** Stores what the card or a start holds under `key`; answers whether the storage took it all. */
function store(
  drafts: Drafts,
  key: string,
  words: string,
  images: readonly string[],
  files: readonly AttachedFile[],
): boolean {
  drafts.write(key, words);
  recordImages(drafts, key, images);
  recordFiles(drafts, key, files);
  return drafts.save();
}

/**
 * Moves what is stored from one place to another. The new place has it before the old one lets go,
 * since the app may end between two writes. A storage too full to hold it twice refuses that, and
 * takes it in the room the old place gives back.
 */
function move(take: () => boolean, letGo: () => void): void {
  const taken = take();
  letGo();
  if (!taken) take();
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
  // The start is named before it holds anything, so nothing stored is without a name.
  const others = going(drafts);
  move(
    () => {
      setGoing(drafts, [...others, id]);
      const named = drafts.save();
      return store(drafts, placeOf(id), start.words, lent.kept, start.files) && named;
    },
    () => {
      drafts.write(START_CARD, "");
      drafts.save();
    },
  );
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

/** Whether `text` is all of `all`, or whole paragraphs of it. */
const says = (all: string, text: string) =>
  `\n\n${all.trim()}\n\n`.includes(`\n\n${text.trim()}\n\n`);

/** `texts` in order, each once, also when the app ended with a start and the card both holding it. */
const joined = (texts: readonly string[]) =>
  texts
    .filter(Boolean)
    .reduce(
      (all, text) =>
        all === "" || says(text, all) ? text : says(all, text) ? all : `${all}\n\n${text}`,
      "",
    );

/**
 * Puts what the starts cut off by the app's end held back into the card's draft, before what was
 * written since. Answers whether there were any, also when the person has not acted on them yet.
 */
export function bringBackStarts(drafts: Drafts): boolean {
  const ids = going(drafts);
  if (ids.length === 0) return false;
  const cutOff = ids.filter((id) => id !== CUT_OFF).map(placeOf);
  const keys = [...cutOff, START_CARD];
  const words = joined(keys.map((key) => drafts.read(key)));
  const images = new Set(keys.flatMap((key) => recordedImages(drafts, key)));
  const files = new Map(
    keys.flatMap((key) => recordedFiles(drafts, key)).map((file) => [file.path, file]),
  );
  // The starts are named until they hold nothing.
  move(
    () => store(drafts, START_CARD, words, [...images], [...files.values()]),
    () => cutOff.forEach((key) => store(drafts, key, "", [], [])),
  );
  setGoing(drafts, [CUT_OFF]);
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
