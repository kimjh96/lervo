// The failed-open marker (ADR-0687, delivery, "Lervo Git hooks"; Orin's condition 4). A Git hook
// whose Lervo call failed lets the action run; when no event could be written either, it appends
// a line to `lervo/failed-open` under the checkout's Git directory, which is not repository
// content. The next Lervo call in that checkout records each line and removes the marker.
import { appendFile, lstat, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeStoreWritable,
  recordKnowledgeActionCheck,
} from "@lervo/repository-knowledge-runtime";

/** A marker larger than this is not read; it is removed, and the gap it held stays unrecorded. */
const MAXIMUM_MARKER_BYTES = 64 * 1024;
const LINE = /^(commit|push|merge|claim) (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z)$/u;

export type FailedOpenAction = "commit" | "push" | "merge" | "claim";

/**
 * `git rev-parse --git-path lervo/failed-open` for a checkout, read from its `.git` entry without
 * running Git, since a hook path that runs on every tool call cannot spawn it. A linked worktree's
 * `.git` file names its own Git directory; `lervo/` is not a common path, so it stays there.
 */
export async function failedOpenMarkerPath(executionRoot: string): Promise<string | null> {
  const entry = resolve(executionRoot, ".git");
  const stats = await lstat(entry).catch(() => null);
  if (stats === null) return null;
  if (stats.isDirectory()) return resolve(entry, "lervo", "failed-open");
  if (!stats.isFile()) return null;
  const named = /^gitdir: (.+)$/mu.exec(await readFile(entry, "utf8").catch(() => ""));
  if (named === null) return null;
  const directory = named[1]!.trim();
  return resolve(
    isAbsolute(directory) ? directory : resolve(executionRoot, directory),
    "lervo",
    "failed-open",
  );
}

/** Appends one line for an action that ran without a recorded check. */
export async function leaveFailedOpenMarker(
  executionRoot: string,
  action: FailedOpenAction,
  now: Date,
): Promise<void> {
  const path = await failedOpenMarkerPath(executionRoot);
  if (path === null) return;
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${action} ${now.toISOString().replace(/\.\d{3}Z$/u, "Z")}\n`, {
    mode: 0o600,
  });
}

/**
 * Records each action the marker holds as `knowledge.action.checked` with `outcome: failed_open`,
 * then removes the marker. The hook that left it could not tell whose session ran the action, so
 * each is `unmanaged`, and nothing was compared, so each is `unverified`. A store that cannot be
 * written keeps the marker for a later call. Returns how many actions were recorded.
 */
export async function replayFailedOpenMarker(
  storage: KnowledgeStoreStorage,
  executionRoot: string,
  checkoutDigest: string,
): Promise<number> {
  if (!knowledgeStoreWritable(storage)) return 0;
  const path = await failedOpenMarkerPath(executionRoot);
  if (path === null) return 0;
  const stats = await lstat(path).catch(() => null);
  if (stats === null || !stats.isFile()) return 0;
  if (stats.size > MAXIMUM_MARKER_BYTES) {
    await rm(path, { force: true });
    return 0;
  }
  const lines = (await readFile(path, "utf8")).split("\n");
  let recorded = 0;
  for (const [index, line] of lines.entries()) {
    const parsed = LINE.exec(line.trim());
    if (parsed === null) continue;
    recordKnowledgeActionCheck(
      storage,
      {
        actor: "unmanaged",
        checkoutDigest,
        action: parsed[1] as FailedOpenAction,
        enforcementPoint: "git_hook",
        acknowledgedRuleSetDigest: null,
        currentRuleSetDigest: null,
        outcome: "failed_open",
        versionVerification: "unverified",
      },
      new Date(parsed[2]!),
      index,
    );
    recorded += 1;
  }
  await rm(path, { force: true });
  return recorded;
}
