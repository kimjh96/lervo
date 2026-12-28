// Starts that failed while the person looked at another view (Lervo ADE sessions, "Keeping"). Each
// stays stored where it was while on its way, with why it failed, until the person opens it.
import type { Drafts, PreparedImage } from "../../../ports";
import { type LentImages, recordedFiles, recordedImages } from "../../conversation/model";
import { FAILED, going, holds, placeOf, record, setGoing } from "./held-start";
import type { FailedStart, StartFailure } from "./store";

/** The code of a failed start whose stored cause cannot be read; what it held still can. */
const CAUSE_UNREADABLE = "start_cause_unreadable";

/** What is stored of a failed start beside its words, images, and files. */
interface Facts {
  readonly failure: StartFailure;
  readonly repository: string;
  readonly repositoryName: string;
  readonly provider: string;
  readonly participants?: readonly string[];
}

const factsPlace = (id: string) => `${placeOf(id)}\u0000failed`;
const failedIds = (drafts: Drafts) => drafts.read(FAILED).split("\n").filter(Boolean);

function factsOf(drafts: Drafts, id: string): Facts {
  try {
    const facts = JSON.parse(drafts.read(factsPlace(id))) as Facts;
    if (typeof facts.failure.code === "string" && typeof facts.repository === "string")
      return facts;
  } catch {
    // Said by its code below.
  }
  const failure = { code: CAUSE_UNREADABLE, stage: null };
  return { failure, repository: "", repositoryName: "", provider: "" };
}

/** Names `ids` as the failed starts, newest first, without those that hold nothing any more. */
function nameFailures(drafts: Drafts, ids: readonly string[]): void {
  const held = ids.filter((id) => holds(drafts, placeOf(id)));
  for (const id of ids) if (!held.includes(id)) drafts.write(factsPlace(id), "");
  drafts.write(FAILED, held.join("\n"));
}

const leavesGoing = (drafts: Drafts, id: string) =>
  setGoing(
    drafts,
    going(drafts).filter((other) => other !== id),
  );

/** The failed start `id` as it is stored, with `images` while the app still has them. */
function storedFailure(
  drafts: Drafts,
  id: string,
  lent: LentImages,
  images: readonly PreparedImage[],
): FailedStart {
  const { failure, repositoryName, ...chosen } = factsOf(drafts, id);
  return {
    id,
    failure,
    repositoryName,
    draft: { ...chosen, instruction: drafts.read(placeOf(id)) },
    images,
    files: recordedFiles(drafts, placeOf(id)),
    hold: {
      lent,
      release: () => {
        record(drafts, placeOf(id), "", [], []);
        nameFailures(drafts, failedIds(drafts));
        leavesGoing(drafts, id);
        drafts.save();
      },
    },
  };
}

/** The failed starts the last run of the app left, newest first. */
export const storedFailures = (drafts: Drafts): FailedStart[] =>
  failedIds(drafts)
    .filter((id) => holds(drafts, placeOf(id)))
    .map((id) => {
      const kept = recordedImages(drafts, placeOf(id));
      return storedFailure(drafts, id, { kept, stored: Promise.resolve(true), unread: false }, []);
    });

/**
 * Stores that the start `id`, which `holdStart` stored, failed. It is named as failed before it is
 * no longer named as on its way, so an app that ends between the two still finds it. A storage that
 * refuses leaves it on its way, and the next start of the app brings it back to the card.
 */
export function keepFailure(
  drafts: Drafts,
  id: string,
  facts: Facts,
  held: { readonly lent: LentImages; readonly images: readonly PreparedImage[] },
): FailedStart {
  drafts.write(factsPlace(id), JSON.stringify(facts));
  nameFailures(drafts, [id, ...failedIds(drafts)]);
  if (drafts.save()) {
    leavesGoing(drafts, id);
    drafts.save();
  }
  return storedFailure(drafts, id, held.lent, held.images);
}

/** The highest number a stored start has, so a new one takes none of their places. */
export const lastStart = (drafts: Drafts): number =>
  Math.max(0, ...[...going(drafts), ...failedIds(drafts)].map(Number).filter(Number.isFinite));
