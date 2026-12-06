// The agent's own working state, restored at the top of every provider `SessionStart` (ADR-0726
// decision 0): what it was doing, its plan checked for freshness, its open work, and its other
// live sessions. It reads as the agent's own state and intent, so after compaction or a restart
// the agent resumes the step it was on without being told; it is not a note from anyone else.
// Everything here is a local read; nothing calls an AI.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { WorkstreamSnapshot } from "@lervo/schemas";

import { isLiveCheckpoint, type SessionCheckpoint } from "./session-checkpoint.js";

const run = promisify(execFile);

/** The restored state's own share of the start context, apart from the base and the room block. */
export const RESUME_CHARACTERS = 3_000;
const SECTION_CHARACTERS = { leftOff: 1_000, workstream: 950, work: 600, others: 300 } as const;
const ITEM_CHARACTERS = 240;
/** The block's first line, by why the session starts. */
export const RESUME_HEADINGS = {
  compact: "Your working state, restored after your context was compacted:",
  resume: "Your working state, restored as you resume this session:",
  startup: "Your working state, restored for this new session:",
  clear: "Your working state, restored for this new session:",
} as const;
export const RESUME_CLOSING =
  "This is your own work. Continue from here without waiting to be told, unless a newer message says otherwise.";

function cut(text: string, characters: number): string {
  const chars = [...text.replace(/\s+/gu, " ").trim()];
  return chars.length <= characters
    ? chars.join("")
    : `${chars.slice(0, characters - 1).join("")}…`;
}

/** Lines while they fit in `characters`; the rest are counted, never silently left out. */
function fitted(lines: readonly string[], characters: number): string[] {
  const kept: string[] = [];
  let used = 0;
  for (const [index, line] of lines.entries()) {
    if (used + line.length + 1 > characters) {
      kept.push(`(${lines.length - index} more not shown)`);
      break;
    }
    kept.push(line);
    used += line.length + 1;
  }
  return kept;
}

/**
 * This session's own checkpoint, or else the newest of the agent's ended sessions in this
 * checkout. A session that is still live is never resumed by another; it is listed instead.
 */
export function checkpointToResume(
  checkpoints: readonly SessionCheckpoint[],
  input: { sessionId: string; agentId: string | null; worktree: string; now: number },
): SessionCheckpoint | null {
  return (
    checkpoints.find((found) => found.sessionId === input.sessionId) ??
    (input.agentId === null
      ? undefined
      : checkpoints.find(
          (found) =>
            found.agentId === input.agentId &&
            found.worktree === input.worktree &&
            !isLiveCheckpoint(found, input.now),
        )) ??
    null
  );
}

function leftOffLines(checkpoint: SessionCheckpoint, sessionId: string): string[] {
  const when =
    checkpoint.sessionId !== sessionId
      ? `in your previous session ${checkpoint.sessionId.slice(0, 8)}`
      : checkpoint.trigger === "pre_compact"
        ? "just before your context was compacted"
        : "at the end of your last turn";
  const lines = [`What you were doing (${when}, ${checkpoint.at}):`];
  if (checkpoint.lastMessage !== null)
    lines.push(`- You last said: ${cut(checkpoint.lastMessage, 600)}`);
  if (checkpoint.commands.length > 0)
    lines.push(
      `- You last ran: ${checkpoint.commands.map((command) => `\`${command.text}\` (${command.status})`).join("; ")}`,
    );
  if (checkpoint.background.length > 0)
    lines.push(
      `- You started in the background, and may still be waiting on: ${checkpoint.background.map((text) => `\`${text}\``).join("; ")}. Check whether each still runs.`,
    );
  if (checkpoint.records.length > 0)
    lines.push(`- The work records you were on: ${checkpoint.records.join(", ")}`);
  return fitted(lines, SECTION_CHARACTERS.leftOff);
}

export interface WorkstreamFreshness {
  readonly head: string | null;
  /** Commits on `HEAD` since the snapshot's head; null when either head is unknown. */
  readonly commitsSince: number | null;
  /** The agent's work records that changed after the snapshot was written. */
  readonly workChangedSince: number;
}

/** How far the checkout moved since the workstream snapshot was written. */
export async function workstreamFreshness(
  worktree: string,
  snapshot: WorkstreamSnapshot,
  workChangedAt: readonly string[],
): Promise<WorkstreamFreshness> {
  const git = (args: string[]) =>
    run("git", args, { cwd: worktree, timeout: 1_000 }).then(
      ({ stdout }) => stdout.trim(),
      () => null,
    );
  const head = await git(["rev-parse", "HEAD"]);
  const base = snapshot.repositoryHead?.commit ?? null;
  const count =
    head === null || base === null || head === base
      ? head === base && head !== null
        ? "0"
        : null
      : await git(["rev-list", "--count", `${base}..${head}`]);
  const updated = Date.parse(snapshot.updatedAt);
  return {
    head,
    commitsSince: count === null || Number.isNaN(Number(count)) ? null : Number(count),
    workChangedSince: workChangedAt.filter((at) => Date.parse(at) > updated).length,
  };
}

function workstreamLines(snapshot: WorkstreamSnapshot, freshness: WorkstreamFreshness): string[] {
  const moved = [
    ...(freshness.commitsSince !== null && freshness.commitsSince > 0
      ? [`${freshness.commitsSince} commits since it was written`]
      : []),
    ...(freshness.commitsSince === null ? ["its head could not be compared with yours"] : []),
    ...(freshness.workChangedSince > 0
      ? [`${freshness.workChangedSince} of your work records changed since`]
      : []),
  ];
  const lines = [
    `Your plan (workstream revision ${snapshot.revision}, ${moved.length === 0 ? "current" : `stale: ${moved.join("; ")}`}): ${cut(snapshot.title, 200)}`,
    `- Your objective: ${cut(snapshot.objective, ITEM_CHARACTERS)}`,
    ...snapshot.nextActions.map(
      (action, index) => `- Your next step ${index + 1}: ${cut(action, ITEM_CHARACTERS)}`,
    ),
    ...snapshot.blockers.map((blocker) => `- What blocks you: ${cut(blocker, ITEM_CHARACTERS)}`),
    ...(snapshot.pendingDecisions ?? []).map(
      (decision) => `- A decision you are waiting on: ${cut(decision.question, ITEM_CHARACTERS)}`,
    ),
  ];
  return fitted(lines, SECTION_CHARACTERS.workstream);
}

function otherSessionLines(
  checkpoints: readonly SessionCheckpoint[],
  input: { sessionId: string; agentId: string | null; now: number },
  shown: SessionCheckpoint | null,
): string[] {
  if (input.agentId === null) return [];
  const others = checkpoints.filter(
    (found) =>
      found.agentId === input.agentId &&
      found.sessionId !== input.sessionId &&
      found.sessionId !== shown?.sessionId &&
      isLiveCheckpoint(found, input.now),
  );
  if (others.length === 0) return [];
  return fitted(
    [
      "You are also working in other sessions right now; do not repeat their steps:",
      ...others.map(
        (found) =>
          `- Session ${found.sessionId.slice(0, 8)} (${found.at}): you last said ${cut(found.lastMessage ?? "nothing yet", 120)}${found.records.length === 0 ? "" : `; on ${found.records.join(", ")}`}`,
      ),
    ],
    SECTION_CHARACTERS.others,
  );
}

export interface ResumeInput {
  readonly sessionId: string;
  /** Why the session starts: after compaction, on resume, or as a new or cleared session. */
  readonly source?: "startup" | "resume" | "clear" | "compact";
  readonly agentId: string | null;
  readonly worktree: string;
  readonly checkpoints: readonly SessionCheckpoint[];
  readonly workstream: { snapshot: WorkstreamSnapshot; freshness: WorkstreamFreshness } | null;
  /** The open work lines the prompt hook shows, headline first. */
  readonly work: readonly string[];
  readonly now?: number;
}

/** The agent's restored working state, or null when there is none to restore. */
export function resumeBlock(input: ResumeInput): string | null {
  const now = input.now ?? Date.now();
  const resume = checkpointToResume(input.checkpoints, { ...input, now });
  const sections = [
    ...(resume === null ? [] : [leftOffLines(resume, input.sessionId)]),
    ...(input.workstream === null
      ? []
      : [workstreamLines(input.workstream.snapshot, input.workstream.freshness)]),
    ...(input.work.length === 0 ? [] : [fitted(input.work, SECTION_CHARACTERS.work)]),
    otherSessionLines(
      input.checkpoints,
      { sessionId: input.sessionId, agentId: input.agentId, now },
      resume,
    ),
  ].filter((lines) => lines.length > 0);
  if (sections.length === 0) return null;
  const text = [
    RESUME_HEADINGS[input.source ?? "startup"],
    ...sections.map((lines) => lines.join("\n")),
    RESUME_CLOSING,
  ].join("\n\n");
  const chars = [...text];
  return chars.length <= RESUME_CHARACTERS
    ? text
    : `${chars.slice(0, RESUME_CHARACTERS - 1).join("")}…`;
}
