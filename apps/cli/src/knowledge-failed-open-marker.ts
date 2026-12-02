// The failed-open marker (ADR-0687, delivery, "Lervo Git hooks"; Orin's condition 4). A gate that
// let an action run without a recorded check, because its Lervo call failed and no event could be
// written, appends a line to `lervo/failed-open` under the checkout's Git directory, which is not
// repository content. The next Lervo call in that checkout records each line and removes it.
import { randomBytes } from "node:crypto";
import { appendFile, lstat, mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeStoreWritable,
  recordKnowledgeActionCheck,
  type KnowledgeActionCheck,
} from "@lervo/repository-knowledge-runtime";

/** A marker larger than this is not read; it is removed, and the gap it held stays unrecorded. */
const MAXIMUM_MARKER_BYTES = 64 * 1024;
const MARKER = "failed-open";
/** The marker, or one a replay claimed by renaming it and did not finish. */
const MARKER_FILE = /^failed-open(?:\.\d+\.[a-f0-9]{16})?$/u;
const TIME = "(\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{3})?Z)";
/** `<action> <enforcement point> <time>`; a line without the point is an older Git hook's. */
const LINE = new RegExp(
  `^(commit|push|merge|claim)(?: (git_hook|lervo_cli|provider_hook))? ${TIME}$`,
  "u",
);

export type FailedOpenAction = KnowledgeActionCheck["action"];
export type FailedOpenPoint = KnowledgeActionCheck["enforcementPoint"];

/**
 * The Git directory of the checkout `directory` is in, read from its `.git` entry without running
 * Git, since a hook path that runs on every tool call cannot spawn it. A linked worktree's `.git`
 * file names its own Git directory; `lervo/` is not a common path, so it stays there, as
 * `git rev-parse --git-path lervo` names it.
 */
async function gitDirectory(directory: string): Promise<string | null> {
  for (let current = resolve(directory); ; current = dirname(current)) {
    const entry = resolve(current, ".git");
    const stats = await lstat(entry).catch(() => null);
    if (stats?.isDirectory() === true) return entry;
    if (stats?.isFile() === true) {
      const named = /^gitdir: (.+)$/mu.exec(await readFile(entry, "utf8").catch(() => ""));
      if (named === null) return null;
      const path = named[1]!.trim();
      return isAbsolute(path) ? path : resolve(current, path);
    }
    if (dirname(current) === current) return null;
  }
}

/** `git rev-parse --git-path lervo/failed-open` for the checkout `directory` is in. */
export async function failedOpenMarkerPath(directory: string): Promise<string | null> {
  const git = await gitDirectory(directory);
  return git === null ? null : resolve(git, "lervo", MARKER);
}

/** Appends one line for an action that ran without a recorded check. */
export async function leaveFailedOpenMarker(
  directory: string,
  action: FailedOpenAction,
  point: FailedOpenPoint,
  now: Date,
): Promise<void> {
  const path = await failedOpenMarkerPath(directory);
  if (path === null) return;
  await mkdir(dirname(path), { recursive: true });
  const time = now.toISOString().replace(/\.\d{3}Z$/u, "Z");
  await appendFile(path, `${action} ${point} ${time}\n`, { mode: 0o600 });
}

/**
 * The marker files to replay, each claimed first: the marker itself is renamed to a name of this
 * replay's own, so a line a gate appends meanwhile starts a new marker instead of being removed
 * unread. A claimed file a stopped replay left behind is replayed as it is.
 */
async function claimedMarkers(directory: string): Promise<string[]> {
  const names = await readdir(directory).catch(() => [] as string[]);
  const claimed: string[] = [];
  for (const name of names.filter((entry) => MARKER_FILE.test(entry)).sort()) {
    if (name !== MARKER) {
      claimed.push(resolve(directory, name));
      continue;
    }
    const own = resolve(directory, `${MARKER}.${process.pid}.${randomBytes(8).toString("hex")}`);
    if (
      await rename(resolve(directory, name), own).then(
        () => true,
        () => false,
      )
    )
      claimed.push(own);
  }
  return claimed;
}

/**
 * Records each action the markers hold as `knowledge.action.checked` with `outcome: failed_open`
 * at the point that let it run, then removes the markers. The gate that left a line could not
 * tell whose session ran the action, so each is `unmanaged`, and nothing was compared, so each is
 * `unverified`. Each record's identity is its file and line, so a replay stopped before the
 * removal records nothing twice. A store that cannot be written keeps the markers for a later
 * call. Returns how many actions were recorded.
 */
export async function replayFailedOpenMarker(
  storage: KnowledgeStoreStorage,
  executionRoot: string,
  checkoutDigest: string,
): Promise<number> {
  if (!knowledgeStoreWritable(storage)) return 0;
  const marker = await failedOpenMarkerPath(executionRoot);
  if (marker === null) return 0;
  let recorded = 0;
  for (const path of await claimedMarkers(dirname(marker))) {
    const stats = await lstat(path).catch(() => null);
    if (stats === null || !stats.isFile()) continue;
    const lines =
      stats.size > MAXIMUM_MARKER_BYTES ? [] : (await readFile(path, "utf8")).split("\n");
    for (const [index, line] of lines.entries()) {
      const parsed = LINE.exec(line.trim());
      if (parsed === null) continue;
      recordKnowledgeActionCheck(
        storage,
        {
          actor: "unmanaged",
          checkoutDigest,
          action: parsed[1] as FailedOpenAction,
          enforcementPoint: (parsed[2] as FailedOpenPoint | undefined) ?? "git_hook",
          acknowledgedRuleSetDigest: null,
          currentRuleSetDigest: null,
          outcome: "failed_open",
          versionVerification: "unverified",
        },
        new Date(parsed[3]!),
        `${path.slice(dirname(path).length + 1)}:${index}`,
      );
      recorded += 1;
    }
    await rm(path, { force: true });
  }
  return recorded;
}
