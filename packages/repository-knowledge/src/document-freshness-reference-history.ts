import { readPathsOfHistory, type PathHistory } from "./document-path-history.js";

/** Git did not answer, so what the documents name is undecided; the detail says what failed. */
const PATH_HISTORY_UNREADABLE = "freshness_path_history_unreadable";

/** What the lookup in history could not say, so an undecided path is not read as a removed one. */
export type DocumentPathHistoryHealth = {
  /** Documents that name an absent path history did not decide, and that are not asked about. */
  waitingDocuments: number;
  /** Why what was read could not be kept, so that the next observation reads it again. */
  notKept?: string;
} & (
  | { status: Exclude<PathHistory["status"], "unavailable"> }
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

/** Which of `keys` history held, as a file or as a folder that a file was in. */
function heldKeys(paths: ReadonlySet<string>, keys: ReadonlySet<string>): Set<string> {
  const held = new Set<string>();
  // Only prefixes as deep as the deepest key are compared.
  const depth = Math.max(0, ...[...keys].map((key) => key.split("/").length));
  for (const path of paths) {
    let end = -1;
    for (let level = 0; level < depth; level += 1) {
      end = path.indexOf("/", end + 1);
      const prefix = end === -1 ? path : path.slice(0, end);
      if (keys.has(prefix)) held.add(prefix);
      if (end === -1) break;
    }
  }
  return held;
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
  const { paths, status, detail, notKept } = await readPathsOfHistory(from);
  const held = heldKeys(paths, new Set(asked.map(withoutEndingSlashes)));
  const absent = new Set(asked.filter((target) => !held.has(withoutEndingSlashes(target))));
  const unread = status === "reading" || status === "unavailable";
  return {
    neverTracked: status === "read" ? absent : new Set(),
    undecided: unread ? absent : new Set(),
    health: {
      waitingDocuments: 0,
      ...(notKept === undefined ? {} : { notKept }),
      ...(status === "unavailable"
        ? { status, reasonCode: PATH_HISTORY_UNREADABLE, detail: detail ?? "unknown" }
        : { status }),
    },
  };
}
