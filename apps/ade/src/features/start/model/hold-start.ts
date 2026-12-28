// Stores work on its way to the core until the core has answered (Lervo ADE sessions, "Keeping"). It
// loads with the part that starts work; the first screen only brings back what `held-start.ts` reads.
import type { AttachedFile, Drafts } from "../../../ports";
import { forgetImages, type LentImages } from "../../conversation/model";
import { going, placeOf, record, setGoing, START_CARD } from "./held-start";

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
    record(drafts, placeOf(id), "", [], []);
    drafts.save();
  };
  // The start is named before it holds anything, so nothing stored is without a name.
  setGoing(drafts, [...going(drafts), id]);
  record(drafts, placeOf(id), start.words, lent.kept, start.files);
  drafts.write(START_CARD, "");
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
