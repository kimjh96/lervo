// The commits no check of committed text has looked at (ADR-0968), for the report. A record only
// knows the commits a check found, so what no check found shows in Git's own log of each checkout.
import { open, stat } from "node:fs/promises";
import { resolve } from "node:path";

import { boundedConcurrency } from "@lervo/orchestrator";
import type { WrittenRecord } from "@lervo/repository-knowledge-runtime";

import { gitDirectory } from "./git-directory-markers.js";
import { commitsMadeSince } from "./written-commit-files.js";
import { listWorktrees } from "./workspace-start-effects.js";

/** How long Git may take over all the checkouts; one it did not reach counts as not read. */
const GIT_READS_MS = 20_000;
/** Git processes of one report running at once. */
const READS_AT_ONCE = 8;
/** How much of a log's end is read for its last line, which holds one subject line. */
const LOG_END_BYTES = 4 * 1024;

export interface UnjudgedCommits {
  /** Commits made in a checkout that still exists and that no record holds. */
  commits: number;
  /** The checkouts those were made in. */
  checkouts: number;
  /** Checkouts whose log could not be read; how many commits they hold unjudged is unknown. */
  unread: number;
}

/**
 * From when a checkout's log can be compared with its record: a full record dropped its oldest
 * commits, which its own count holds, so what was made before the oldest one kept says nothing.
 */
function comparedSince(record: WrittenRecord | undefined, since: Date): Date {
  if (record?.dropped === undefined || record.dropped.commits === 0) return since;
  const oldest = Math.min(...record.commits.map(({ seenAt }) => Date.parse(seenAt)));
  return new Date(Math.max(since.getTime(), oldest));
}

/** The newest step in the end of a log of HEAD: Git appends one line a step, with its time. */
const NEWEST_STEP = / (\d+) [+-]\d{4}\t[^\n]*\n$/u;

/**
 * Whether HEAD of the checkout last moved before `since`, by the last line of its log, so no commit
 * was made there after it. Most worktrees of a repository are at rest, and this spares a Git process
 * for each. The file's own time does not tell, since Git's upkeep rewrites every log. When the files
 * do not say, Git is asked, and its failure is counted.
 */
async function atRestSince(checkout: string, since: Date): Promise<boolean> {
  try {
    await stat(resolve(checkout, ".git"));
    const directory = await gitDirectory(checkout);
    if (directory === null) return false;
    const log = await open(resolve(directory, "logs", "HEAD"));
    try {
      const { size } = await log.stat();
      const end = Buffer.alloc(Math.min(size, LOG_END_BYTES));
      await log.read(end, 0, end.length, size - end.length);
      const newest = NEWEST_STEP.exec(end.toString("utf8"))?.[1];
      return newest !== undefined && Number(newest) < Math.floor(since.getTime() / 1000);
    } finally {
      await log.close();
    }
  } catch {
    return false;
  }
}

/** Counts them since `since`; null when Git cannot say which checkouts the repository has. */
export async function unjudgedCommits(
  root: string,
  records: readonly WrittenRecord[],
  since: Date,
): Promise<UnjudgedCommits | null> {
  const listed = await listWorktrees(root).catch(() => null);
  if (listed === null) return null;
  const recordOf = new Map(records.map((record) => [record.checkout, record]));
  const held = new Set(records.flatMap(({ commits }) => commits.map(({ hash }) => hash)));
  const deadlineAt = performance.now() + GIT_READS_MS;
  const atOnce = boundedConcurrency(READS_AT_ONCE);
  const counts = await Promise.all(
    [...listed.paths].map((checkout) =>
      atOnce(async () => {
        const from = comparedSince(recordOf.get(checkout), since);
        if (await atRestSince(checkout, from)) return 0;
        const made = await commitsMadeSince(checkout, from, deadlineAt).catch(() => null);
        return made && made.filter(({ hash }) => !held.has(hash)).length;
      }),
    ),
  );
  const read = counts.filter((count) => count !== null);
  return {
    commits: read.reduce((total, count) => total + count, 0),
    checkouts: read.filter((count) => count > 0).length,
    unread: counts.length - read.length,
  };
}
