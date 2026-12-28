import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  AGENT_MEMORY_LIST_LIMIT,
  checksSettled,
  failedCheckLessons,
  failedChecks,
  failingPlaces,
  namedFiles,
  type CheckRun,
  type FailedCheck,
} from "@lervo/repository-knowledge";

import { recordWorkMemory } from "./agent-memory-from-work.js";
import { baseRef } from "./agent-memory-git.js";
import { changedFiles, filesAt, fixedFiles, holdsCommit } from "./agent-memory-pushed-change.js";
import {
  holdPushedHead,
  listPushedHeads,
  removePushedHead,
  type PushedHead,
} from "./agent-memory-pushed-heads.js";
import type { AgentMemoryEvidenceCheck } from "./agent-memory-store.js";
import { CheckForgeError, type CheckForge } from "./check-forge.js";

/**
 * Keeps the checks that failed on a pushed commit as lessons of the agent that pushed it (ADR-0896).
 * A head is read once, when what its checks said is settled: a later push replaced it, the base
 * branch took it, or a day passed. Nothing waits on a check, and no agent is called.
 */

/** Checks start some time after the push; a head replaced or merged sooner still gives them this. */
const SETTLE_MS = 10 * 60_000;
/** After this a head is read as it is: neither a stuck check nor a reason only it lacks holds it. */
const LATEST_MS = 24 * 3_600_000;
/**
 * A head whose read settled nothing is not read again sooner. While its checks run it also waits as
 * long again as it had: a report nobody closes would else take a read an hour, all day.
 */
const RETRY_MS = 3_600_000;
/**
 * How long one cycle starts reads for, so a grown queue does not hold the cycle. It is time, not a
 * count: most heads take under a second, and four a cycle fell behind a team's pushes.
 */
const READING_MS = 60_000;

export interface KeptFailedChecks {
  /** Lessons written this cycle. */
  readonly kept: number;
  /** Heads given up before their checks were read. */
  readonly givenUp: number;
  /** Heads let go because no remote is on a forge host Lervo can read: their checks stay unknown. */
  readonly withoutForge: number;
  /** Heads whose last read failed, and why the newest did; null when none did. */
  readonly unread: { readonly heads: number; readonly reason: string } | null;
}

interface FailedChecksInput {
  readonly root: string;
  readonly store: KnowledgeStoreStorage;
  readonly forge: CheckForge;
  readonly checkEvidence: AgentMemoryEvidenceCheck;
  readonly now: Date;
  /** Milliseconds on a clock that only moves forward: what the reads of this cycle took. */
  readonly clock: () => number;
}

const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Whether a head whose last read settled nothing still waits for its next one. */
function waits(head: PushedHead, now: Date): boolean {
  if (head.waiting === null) return false;
  const [pushed, read] = [Date.parse(head.pushedAt), Date.parse(head.waiting.at)];
  const waited = now.getTime() - read;
  if (waited < RETRY_MS) return true;
  const late = now.getTime() - pushed >= LATEST_MS;
  return head.waiting.unread === null && !late && waited < read - pushed;
}

/** The newest later push of the head's branch; undefined when the head is its newest. */
function pushedAfter(head: PushedHead, heads: readonly PushedHead[]): PushedHead | undefined {
  return heads.slice(heads.indexOf(head) + 1).findLast(({ ref }) => ref === head.ref);
}

/**
 * What the failed runs said, with the files each names among those the change and its fix touched. A
 * log also names the tools it ran, so any other file counts only as a place it says it failed at.
 */
async function readFailures(
  forge: CheckForge,
  runs: readonly CheckRun[],
  files: { readonly touched: readonly string[]; readonly repository: readonly string[] },
  late: boolean,
): Promise<FailedCheck[]> {
  const failures: FailedCheck[] = [];
  for (const check of runs) {
    let reason: string | null = null;
    let unread = false;
    try {
      reason = await forge.reason(check.id);
    } catch (error) {
      // A reason that holds for every head says nothing of this one, so its age settles nothing.
      if (!late || (error instanceof CheckForgeError && error.forgeWide)) throw error;
      unread = true;
    }
    failures.push({
      check,
      reason,
      unread,
      files: namedFiles(reason ?? "", { changed: files.touched, repository: [] }),
      places: failingPlaces(reason ?? "", files.repository),
    });
  }
  return failures;
}

/**
 * The files a lesson is delivered on: the ones it names and the fix touched. When it names none and
 * the next push left the change's files alone, that push fixed nothing known, so the change's.
 */
function lessonFiles(
  named: readonly string[],
  fixed: readonly string[],
  changed: readonly string[],
): readonly string[] {
  if (named.length === 0 && !fixed.some((path) => changed.includes(path))) return changed;
  const about = [...new Set([...named, ...fixed])];
  return about.length > AGENT_MEMORY_LIST_LIMIT && named.length > 0 ? named : about;
}

/** Reads one head's checks. Answers the lessons written, or null while a run can still change them. */
async function settleHead(
  input: FailedChecksInput,
  head: PushedHead,
  next: PushedHead | undefined,
  base: string | null,
): Promise<number | null> {
  const { root, store, forge, checkEvidence, now } = input;
  const late = now.getTime() - Date.parse(head.pushedAt) >= LATEST_MS;
  const runs = await forge.checks(head.commit);
  if (!late && !checksSettled(runs)) return null;
  const failed = failedChecks(runs);
  if (failed.length === 0) return 0;
  const changed = await changedFiles(root, head.commit, base);
  const fixed = next === undefined ? [] : await fixedFiles(root, head.commit, next.commit);
  const touched = [...new Set([...changed, ...fixed])];
  const repository = await filesAt(root, head.commit);
  const failures = await readFailures(forge, failed, { touched, repository }, late);
  const lessons = failedCheckLessons(head.commit, failures, runs);
  for (const { subject, text, files, places } of lessons) {
    const refused = await recordWorkMemory(
      store,
      {
        kind: "check_failed",
        agent: { agentId: head.agentId, workspaceId: head.workspaceId },
        commit: head.commit,
        lesson: { subject, text },
        // A test the change broke from outside it is where the lesson is needed next (ADR-1074).
        paths: [...new Set([...lessonFiles(files, fixed, changed), ...places])],
      },
      checkEvidence,
      now,
    );
    if (refused !== null) throw new Error(`A failed check was not kept: ${refused}`);
  }
  return lessons.length;
}

export async function keepFailedChecks(input: FailedChecksInput): Promise<KeptFailedChecks> {
  const { root, now, clock } = input;
  const { heads, givenUp } = await listPushedHeads(root, now);
  if (heads.length === 0) return { kept: 0, givenUp, withoutForge: 0, unread: null };
  const base = await baseRef(root);
  const unread = new Map(
    heads.flatMap((head) =>
      head.waiting === null || head.waiting.unread === null
        ? []
        : [[head.commit, head.waiting.unread] as const],
    ),
  );
  let kept = 0;
  const started = clock();
  for (const head of heads) {
    if (clock() - started >= READING_MS) break;
    const age = now.getTime() - Date.parse(head.pushedAt);
    if (age < SETTLE_MS || waits(head, now)) continue;
    const next = pushedAfter(head, heads);
    try {
      const due =
        age >= LATEST_MS ||
        next !== undefined ||
        (base !== null && (await holdsCommit(root, base, head.commit)));
      if (!due) continue;
      const written = await settleHead(input, head, next, base);
      unread.delete(head.commit);
      if (written === null) await holdPushedHead(root, head, null, now);
      else {
        kept += written;
        await removePushedHead(root, head);
      }
    } catch (error) {
      if (error instanceof CheckForgeError && error.code === "forge_unsupported") {
        for (const waiting of heads) await removePushedHead(root, waiting);
        return { kept, givenUp, withoutForge: heads.length, unread: null };
      }
      const reason = said(error);
      unread.set(head.commit, reason);
      await holdPushedHead(root, head, reason, now);
      // The next head would get the same answer, so the rest wait for a later cycle unasked.
      if (error instanceof CheckForgeError && error.forgeWide) break;
    }
  }
  const reason = [...unread.values()].at(-1);
  return {
    kept,
    givenUp,
    withoutForge: 0,
    unread: reason === undefined ? null : { heads: unread.size, reason },
  };
}

/** Why the step counts as failed: checks nobody could read, now or for good; null when none. */
export function failedChecksUnread({ givenUp, unread }: KeptFailedChecks): string | null {
  const parts = [
    ...(unread === null ? [] : [`${unread.heads} pushed commits wait unread: ${unread.reason}`]),
    ...(givenUp === 0 ? [] : [`${givenUp} pushed commits given up unread`]),
  ];
  return parts.length === 0 ? null : parts.join("; ");
}
