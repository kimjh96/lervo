import { pathsInHistory, type PathsInHistory } from "./document-path-history.js";

/** History could not be read, so what the documents name is undecided; the detail says why. */
const PATH_HISTORY_UNREADABLE = "freshness_path_history_unreadable";

/** What the lookup in history could not say, so an undecided path is not read as a removed one. */
export type DocumentPathHistoryHealth = {
  /** Documents that name an absent path history did not decide, and that are not asked about. */
  waitingDocuments: number;
} & (
  | { status: Exclude<PathsInHistory["status"], "unavailable"> }
  | { status: "unavailable"; reasonCode: typeof PATH_HISTORY_UNREADABLE; detail: string }
);

/** What history says of the absent targets it was asked about. */
export interface ReferenceTargetHistory {
  /** Those that no commit of the history ever held. */
  neverTracked: ReadonlySet<string>;
  /** Those it could not say it of: the history was not read to its end. */
  undecided: ReadonlySet<string>;
  health: DocumentPathHistoryHealth;
}

const withoutEndingSlashes = (target: string) => target.replace(/\/+$/u, "");

/** A path below the repository's root as Git writes one; history holds no other. */
function askable(target: string): boolean {
  const segments = withoutEndingSlashes(target).split("/");
  return (
    target.length > 0 &&
    !target.startsWith("/") &&
    !target.includes("\0") &&
    !target.includes("\\") &&
    segments.every((segment) => segment !== "" && segment !== "." && segment !== "..")
  );
}

/**
 * ADR-0558, ADR-1152: which absent reference targets the repository never held. A target that Git
 * cannot take as a path of this repository, and every target in a shallow clone, whose history
 * stays cut, counts as held. While the rest of the history is unread, a target is undecided.
 */
export async function referenceTargetHistory(input: {
  root: string;
  head: string;
  /** The commit Lervo assembled for a knowledge store view, when `head` stands on one. */
  assembledCommit: string | null;
  targets: Iterable<string>;
  readMilliseconds?: number;
}): Promise<ReferenceTargetHistory> {
  const { targets, ...from } = input;
  const asked = [...new Set(targets)].filter(askable);
  if (asked.length === 0)
    return {
      neverTracked: new Set(),
      undecided: new Set(),
      health: { status: "read", waitingDocuments: 0 },
    };
  const { held, status, detail } = await pathsInHistory({
    ...from,
    asked: [...new Set(asked.map(withoutEndingSlashes))],
  });
  const absent = new Set(asked.filter((target) => !held.has(withoutEndingSlashes(target))));
  const unread = status === "reading" || status === "unavailable";
  return {
    neverTracked: status === "read" ? absent : new Set(),
    undecided: unread ? absent : new Set(),
    health: {
      waitingDocuments: 0,
      ...(status === "unavailable"
        ? { status, reasonCode: PATH_HISTORY_UNREADABLE, detail: detail ?? "unknown" }
        : { status }),
    },
  };
}
