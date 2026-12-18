// The failed-open marker (ADR-0687, delivery, "Lervo Git hooks"; Orin's condition 4). A gate that
// let an action run without a recorded check, because its Lervo call failed and no event could be
// written, appends a line to `lervo/failed-open` under the checkout's Git directory, which is not
// repository content. The next Lervo call in that checkout records each line and removes it.
import { appendFile, lstat, mkdir, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeStoreWritable,
  recordKnowledgeActionCheck,
  type KnowledgeActionCheck,
} from "@lervo/repository-knowledge-runtime";

import { claimMarkerFiles, gitMarkerPath, markerGone } from "./git-directory-markers.js";

/** A marker larger than this is not read; it is removed, and the gap it held stays unrecorded. */
const MAXIMUM_MARKER_BYTES = 64 * 1024;
const MARKER = "failed-open";
const TIME = "(\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{3})?Z)";
/** `<action> <enforcement point> <time>`; a line without the point is an older Git hook's. */
const LINE = new RegExp(
  `^(commit|push|merge|claim)(?: (git_hook|lervo_cli|provider_hook))? ${TIME}$`,
  "u",
);

export type FailedOpenAction = KnowledgeActionCheck["action"];
export type FailedOpenPoint = KnowledgeActionCheck["enforcementPoint"];

/** `git rev-parse --git-path lervo/failed-open` for the checkout `directory` is in. */
export async function failedOpenMarkerPath(directory: string): Promise<string | null> {
  return gitMarkerPath(directory, MARKER);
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
 * The kind of a replay failure: the error's name and code, never its message, which names the
 * checkout's path. The pre-tool hook tells a session each kind once (pli_376ccf8b).
 */
export function failedOpenReplayKind(error: unknown): string {
  return error instanceof Error
    ? "code" in error && typeof error.code === "string"
      ? `${error.name}:${error.code}`
      : error.name
    : typeof error;
}

/**
 * What a gate or the pre-tool hook says when it could not replay the markers. It says nothing of
 * the action at hand, which a replay never decides: the gate's own answer says whether it was held,
 * allowed, or let run unchecked.
 */
export function failedOpenReplayNotice(error: unknown): string {
  return `Lervo could not replay the actions earlier gates let run unchecked (knowledge_failed_open_replay_failed, ${failedOpenReplayKind(error)}); their marker stays for a later call.`;
}

/**
 * Records each action the markers hold as `knowledge.action.checked` with `outcome: failed_open`
 * at the point that let it run, then removes the markers. Each marker is claimed before it is read
 * (git-directory-markers.ts), so a line a gate appends meanwhile starts a new marker. The gate that
 * left a line could not tell whose session ran the action, so each is `unmanaged`, and nothing was
 * compared, so each is `unverified`. Each record's identity is its file and line, so a replay
 * stopped before the removal records nothing twice. A store that cannot be written keeps the
 * markers for a later call. Returns how many actions were recorded.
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
  for (const path of await claimMarkerFiles(dirname(marker), MARKER)) {
    const stats = await lstat(path).catch(markerGone);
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
