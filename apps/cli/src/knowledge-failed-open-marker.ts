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
  type KnowledgeActionCheckFailure,
} from "@lervo/repository-knowledge-runtime";

import { claimMarkerFiles, gitMarkerPath, markerGone } from "./git-directory-markers.js";

/** A marker larger than this is not read; it is removed, and the gap it held stays unrecorded. */
const MAXIMUM_MARKER_BYTES = 64 * 1024;
const MARKER = "failed-open";
const TIME = "(\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{3})?Z)";
const CAUSE = "(deadline|lervo_missing|gate_failed|check_failed|session_unreadable)";
/**
 * `<action> <enforcement point> <time> [<cause> [<check ID> [<late outcome>]]]` (ADR-0855). A line
 * without the point is an older Git hook's, and one without a cause is from before causes, whose
 * cause stays unknown. Only a deadline's line carries a late outcome.
 */
const LINE = new RegExp(
  `^(commit|push|merge|claim)(?: (git_hook|lervo_cli|provider_hook))? ${TIME}` +
    `(?: ${CAUSE}(?: ([A-Za-z0-9._-]{1,64})(?: (allowed|held))?)?)?$`,
  "u",
);

export type FailedOpenAction = KnowledgeActionCheck["action"];
export type FailedOpenPoint = KnowledgeActionCheck["enforcementPoint"];

/** `git rev-parse --git-path lervo/failed-open` for the checkout `directory` is in. */
export async function failedOpenMarkerPath(directory: string): Promise<string | null> {
  return gitMarkerPath(directory, MARKER);
}

/**
 * Appends one line for an action that ran without a recorded check, with why it ran unchecked.
 * False when no Git directory can hold the marker, so nothing was kept.
 */
export async function leaveFailedOpenMarker(
  directory: string,
  action: FailedOpenAction,
  point: FailedOpenPoint,
  now: Date,
  failure: KnowledgeActionCheckFailure,
): Promise<boolean> {
  const path = await failedOpenMarkerPath(directory);
  if (path === null) return false;
  await mkdir(dirname(path), { recursive: true });
  const time = now.toISOString().replace(/\.\d{3}Z$/u, "Z");
  const fields = [action, point, time, failure.cause];
  if (failure.checkId !== undefined) {
    fields.push(failure.checkId);
    if (failure.lateOutcome !== undefined) fields.push(failure.lateOutcome);
  }
  await appendFile(path, `${fields.join(" ")}\n`, { mode: 0o600 });
  return true;
}

/** The failure a marker line names, or undefined for a line from before causes. */
function markerFailure(parsed: RegExpExecArray): KnowledgeActionCheckFailure | undefined {
  const [cause, checkId, lateOutcome] = [parsed[4], parsed[5], parsed[6]];
  if (cause === undefined) return undefined;
  const id = checkId === undefined ? {} : { checkId };
  if (cause === "deadline")
    return {
      cause,
      ...id,
      ...(lateOutcome === undefined ? {} : { lateOutcome: lateOutcome as "allowed" | "held" }),
    };
  // A late outcome on any other cause is not a line a Lervo writer leaves; its cause still holds.
  return { cause: cause as Exclude<KnowledgeActionCheckFailure["cause"], "deadline">, ...id };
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
 * compared, so each is `unverified`. A line that names why its action ran unchecked keeps the cause,
 * the check's ID, and a late check's outcome (ADR-0855). Each record's identity is its file and line, so a replay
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
      const failure = markerFailure(parsed);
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
          ...(failure === undefined ? {} : { failure }),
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
