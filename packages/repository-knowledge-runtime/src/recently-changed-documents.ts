// ADR-1161: which documents people and agents change now. A proposal is shown to a session that
// changes its document, so the documents changed most are normalized first.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { KNOWLEDGE_PROPOSAL_AGE_DAYS } from "./knowledge-proposal-lifecycle.js";

const execute = promisify(execFile);
const MAXIMUM_LOG_BYTES = 64 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60_000;
/** Every Lervo commit identity ends so; its own upkeep says nothing about who works where. */
const LERVO_COMMIT_DOMAIN = "@lervo.invalid";
const COMMIT_MARK = "\0";

/** How many commits of the log changed each path, without Lervo's own. */
export function countChangedDocuments(log: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const commit of log.split(COMMIT_MARK).slice(1)) {
    const [author = "", ...paths] = commit.split("\n");
    if (author.endsWith(LERVO_COMMIT_DOMAIN)) continue;
    for (const path of new Set(paths))
      if (path !== "") counts.set(path, (counts.get(path) ?? 0) + 1);
  }
  return counts;
}

/**
 * The commits that changed each Markdown document in the days before a proposal is handed to an
 * agent whose change does not touch it. Its cost follows those days, not the history. `null` when
 * Git does not answer: the order is then unknown, not empty.
 */
export async function recentlyChangedDocuments(
  repositoryRoot: string,
  now: Date,
): Promise<ReadonlyMap<string, number> | null> {
  const since = new Date(now.getTime() - KNOWLEDGE_PROPOSAL_AGE_DAYS * DAY_MS).toISOString();
  try {
    const { stdout } = await execute(
      "git",
      [
        "--no-optional-locks",
        "-c",
        "core.quotePath=false",
        "-C",
        repositoryRoot,
        "log",
        `--since=${since}`,
        "--format=%x00%ae",
        "--name-only",
        "--no-renames",
        "HEAD",
        "--",
        "*.md",
      ],
      { encoding: "utf8", maxBuffer: MAXIMUM_LOG_BYTES },
    );
    return countChangedDocuments(stdout);
  } catch {
    return null;
  }
}
