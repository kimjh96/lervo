// ADR-0990: what a checkout's commits add beyond the default branch, and the decision records that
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

import { defaultBranchCommit } from "./decision-merged-records.js";
import { readRevisionFiles } from "./knowledge-output-format-scope.js";

const execute = promisify(execFile);
const MAXIMUM_OUTPUT_BYTES = 64 * 1024 * 1024;

/** Marks an added line, so that no added text can look like the `+++` line that names a file. */
const ADDED = ">";
const FILE_LINE = "+++ b/";

export interface DecisionLanding {
  change: DecisionLandingChange;
  /** The records the change edits or cites, as `HEAD` holds them. */
  records: DecisionRecordIdentity[];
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

/** Reads the change `HEAD` would bring to the default branch, within `timeoutMs`. */
export async function readDecisionLanding(
  checkout: string,
  timeoutMs: number,
): Promise<DecisionLanding> {
  const deadline = performance.now() + timeoutMs;
  const git = async (args: string[]) => {
    const timeout = Math.max(1, Math.floor(deadline - performance.now()));
    const options = { cwd: checkout, timeout, maxBuffer: MAXIMUM_OUTPUT_BYTES };
    return (await execute("git", ["-c", "core.quotePath=false", ...args], options)).stdout;
  };
  const base = await defaultBranchCommit(checkout);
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
      // Not `--merge-base`: that one fails where a branch and main merged each other, which leaves
      // more than one merge base. This form takes one of them.
      `${base}...HEAD`,
      "--",
    ]),
  );
  if (change.code.size === 0) return { change, records: [] };
  const numbers = [...change.cited.keys()];
  const listed =
    numbers.length === 0
      ? ""
      : await git(["ls-files", "-z", "--", ...numbers.map((number) => `:(glob)**/${number}-*`)]);
  const candidates = new Set(
    [...change.paths, ...listed.split("\0")].filter(relationWebReadsDocument),
  );
  const contents = await readRevisionFiles(checkout, "HEAD", [...candidates]);
  const records = [...contents]
    .map(([path, content]) => ({ path, adr: documentAdr(path, content), content }))
    .filter(({ adr }) => adr !== null);
  return { change, records };
}
