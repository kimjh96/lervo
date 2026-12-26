/**
 * What a source capture reads last: HEAD, the paths that differ from it, and the untracked files.
 * One `git status` answers all three, so a capture does not start a process for each. It takes no
 * lock on the index, so a user's own `git add` never fails because of it.
 */
export const CLOSING_OBSERVATION_ARGUMENTS: readonly string[] = [
  "--no-optional-locks",
  "status",
  "--porcelain=v2",
  "-z",
  "--branch",
  "--no-ahead-behind",
  "--no-renames",
  "--untracked-files=all",
];

/** The same difference read against HEAD directly, for the entries a status cannot decide. */
export const CHANGED_SINCE_HEAD_ARGUMENTS: readonly string[] = [
  "diff",
  "--name-only",
  "-z",
  "--diff-filter=ACMRTUXB",
  "HEAD",
];

export interface ClosingObservation {
  /** Null while the branch has no commit. */
  head: string | null;
  /** Null when only a comparison with HEAD can tell which paths differ from it. */
  changed: string[] | null;
  untracked: string[];
}

const HEAD_HEADER = "# branch.oid ";
const NO_COMMIT = "(initial)";
const UNTRACKED_ENTRY = "? ";
const HEADER = "# ";
/** Fields before the path of an ordinary entry: `1 XY sub mH mI mW hH hI <path>`. */
const FIELDS_BEFORE_PATH = 8;

/**
 * A status compares HEAD with the index and the index with the working tree, never HEAD with the
 * working tree. When only one of the two differs, that is the answer. When both do, the working
 * tree may be back at HEAD; and a submodule, a merge conflict and an intent to add have their own
 * rules in a diff. A status also calls a file modified from its size alone, though Git would store
 * the same bytes for it, as with CRLF under an `eol` attribute. Those are left to the diff.
 */
export function readClosingObservation(output: string): ClosingObservation {
  const untracked: string[] = [];
  const changed: string[] = [];
  let head: string | null = null;
  let decided = true;
  for (const entry of output.split("\0")) {
    if (entry.length === 0) continue;
    if (entry.startsWith(UNTRACKED_ENTRY)) untracked.push(entry.slice(UNTRACKED_ENTRY.length));
    else if (entry.startsWith(HEAD_HEADER)) {
      const oid = entry.slice(HEAD_HEADER.length);
      head = oid === NO_COMMIT ? null : oid;
    } else if (entry.startsWith(HEADER)) continue;
    else {
      const fields = entry.split(" ");
      const states = fields[1] ?? "";
      const inOnePlace = /^(?:[MATD]\.|\.[TD])$/u.test(states) && fields[2]?.startsWith("N");
      if (!inOnePlace) decided = false;
      else if (!states.includes("D")) changed.push(fields.slice(FIELDS_BEFORE_PATH).join(" "));
    }
  }
  return { head, changed: decided ? changed : null, untracked };
}
