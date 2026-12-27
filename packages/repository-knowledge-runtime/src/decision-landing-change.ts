// ADR-0995: what a checkout's commits add beyond the default branch, and the decision records that
// change can implement. The cost follows the change: Git compares the two, and only the records the
// change edits or cites are read.
import { execFile } from "@lervo/bounded-process";
import { promisify } from "node:util";

import {
  citedDecisionNumbers,
  documentAdr,
  relationWebReadsDocument,
  type DecisionLandingChange,
  type DecisionRecordIdentity,
} from "@lervo/repository-knowledge";

import type { CheckoutRange } from "./decision-merged-records.js";
import {
  numberedDocumentPaths,
  numberInName,
  type DecisionNamesFile,
} from "./decision-record-names.js";
import { readRevisionFiles } from "./knowledge-output-format-scope.js";

const execute = promisify(execFile);
const MAXIMUM_OUTPUT_BYTES = 64 * 1024 * 1024;

/** Marks an added line, so that no added text can look like the `+++` line that names a file. */
const ADDED = ">";
const FILE_LINE = "+++ b/";

export interface DecisionLanding {
  change: DecisionLandingChange;
  /** The records the change edits or cites, as the branch's commit holds them. */
  records: DecisionRecordIdentity[];
  /** Why the numbered documents could not be kept for the next check, or null. */
  namesUnkept: string | null;
}

function landingChange(diff: string): DecisionLandingChange {
  const paths = new Set<string>();
  const code = new Set<string>();
  const cited = new Map<string, string>();
  let path: string | null = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      // Git ends a name that holds a space with a tab; a deleted file has no name on this line.
      path = line.startsWith(FILE_LINE) ? line.slice(FILE_LINE.length).replace(/\t$/u, "") : null;
      if (path === null) continue;
      paths.add(path);
      if (!relationWebReadsDocument(path)) code.add(path);
    } else if (path !== null && code.has(path) && line.startsWith(ADDED))
      for (const number of citedDecisionNumbers(line))
        if (!cited.has(number)) cited.set(number, path);
  }
  return { paths, code, cited };
}

/**
 * Reads the change `head` would bring to the default branch at `base`, within `timeoutMs`. Where the
 * two merged each other there is more than one commit they parted at; `base...head` takes the one
 * Git names first. The records are read from `recordsAt`, a later commit when one may have settled
 * them since. `names` keeps the numbered documents between checks; without it each check that finds
 * a cited number lists the whole commit.
 */
export async function readDecisionLanding(
  checkout: string,
  { base, head }: CheckoutRange,
  timeoutMs: number,
  {
    recordsAt = head,
    names = null,
  }: { recordsAt?: string | undefined; names?: DecisionNamesFile | null } = {},
): Promise<DecisionLanding> {
  const deadline = performance.now() + timeoutMs;
  const git = async (args: string[]) => {
    const timeout = Math.max(1, Math.floor(deadline - performance.now()));
    const options = { cwd: checkout, timeout, maxBuffer: MAXIMUM_OUTPUT_BYTES };
    return (await execute("git", ["-c", "core.quotePath=false", ...args], options)).stdout;
  };
  const change = landingChange(
    await git([
      "diff",
      "--unified=0",
      "--no-renames",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      `--output-indicator-new=${ADDED}`,
      `${base}...${head}`,
      "--",
    ]),
  );
  if (change.code.size === 0) return { change, records: [], namesUnkept: null };
  // The records are the ones that commit holds. The checkout may be on another branch by now.
  const numbered =
    change.cited.size === 0
      ? { paths: [], unkept: null }
      : await numberedDocumentPaths(git, recordsAt, names);
  const cited = numbered.paths.filter((path) => change.cited.has(numberInName(path)));
  const candidates = new Set([...change.paths, ...cited].filter(relationWebReadsDocument));
  const contents = await readRevisionFiles(checkout, recordsAt, [...candidates]);
  const records = [...contents]
    .map(([path, content]) => ({ path, adr: documentAdr(path, content), content }))
    .filter(({ adr }) => adr !== null);
  return { change, records, namesUnkept: numbered.unkept };
}
