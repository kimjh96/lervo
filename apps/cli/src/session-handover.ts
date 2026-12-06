// The handover block that opens every provider `SessionStart` (ADR-0726 decision 0): where the
// agent left off, its whole workstream checked for freshness, its open work, and its other live
// sessions, so a compacted or new session continues the step it was on without being told.
// Everything here is a local read; nothing calls an AI.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { WorkstreamSnapshot } from "@lervo/schemas";

import type { SessionCheckpoint } from "./session-checkpoint.js";

const run = promisify(execFile);

/** The block's own share of the start context, apart from the base and the room block. */
export const HANDOVER_CHARACTERS = 3_000;
const SECTION_CHARACTERS = { leftOff: 1_000, workstream: 950, work: 650, others: 200 } as const;
const ITEM_CHARACTERS = 240;
/** Another session of the agent counts as live while its checkpoint is this recent. */
const LIVE_SESSION_MS = 2 * 60 * 60 * 1000;
export const HANDOVER_CLOSING =
  "You are continuing your own work. Pick up from where you left off without waiting to be told, unless a newer message says otherwise.";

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

/** This session's own checkpoint, or else the newest of another session of the same agent here. */
export function checkpointToResume(
  checkpoints: readonly SessionCheckpoint[],
  input: { sessionId: string; agentId: string | null; worktree: string },
): SessionCheckpoint | null {
  return (
    checkpoints.find((found) => found.sessionId === input.sessionId) ??
    (input.agentId === null
      ? undefined
      : checkpoints.find(
          (found) => found.agentId === input.agentId && found.worktree === input.worktree,
        )) ??
    null
  );
}

function leftOffLines(checkpoint: SessionCheckpoint, sessionId: string): string[] {
  const whose =
    checkpoint.sessionId === sessionId
      ? "this session"
      : `your session ${checkpoint.sessionId.slice(0, 8)}`;
  const lines = [
    `Where you left off (${whose}, ${checkpoint.trigger === "pre_compact" ? "before compaction" : "at the end of a turn"}, ${checkpoint.at}):`,
  ];
  if (checkpoint.lastMessage !== null)
    lines.push(`- Your last message: ${cut(checkpoint.lastMessage, 600)}`);
  if (checkpoint.commands.length > 0)
    lines.push(
      `- Your last commands: ${checkpoint.commands.map((command) => `\`${command.text}\` (${command.status})`).join("; ")}`,
    );
  if (checkpoint.background.length > 0)
    lines.push(
      `- Started in the background (check whether each still runs): ${checkpoint.background.map((text) => `\`${text}\``).join("; ")}`,
    );
  if (checkpoint.records.length > 0)
    lines.push(`- Work records you were on: ${checkpoint.records.join(", ")}`);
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
    `Your workstream (revision ${snapshot.revision}, ${moved.length === 0 ? "current" : `stale: ${moved.join("; ")}`}): ${cut(snapshot.title, 200)}`,
    `- Objective: ${cut(snapshot.objective, ITEM_CHARACTERS)}`,
    ...snapshot.nextActions.map(
      (action, index) => `- Next ${index + 1}: ${cut(action, ITEM_CHARACTERS)}`,
    ),
    ...snapshot.blockers.map((blocker) => `- Blocker: ${cut(blocker, ITEM_CHARACTERS)}`),
    ...(snapshot.pendingDecisions ?? []).map(
      (decision) => `- Decision pending: ${cut(decision.question, ITEM_CHARACTERS)}`,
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
      input.now - Date.parse(found.at) < LIVE_SESSION_MS,
  );
  if (others.length === 0) return [];
  return fitted(
    [
      "Your other live sessions (do not repeat their steps):",
      ...others.map(
        (found) =>
          `- ${found.sessionId.slice(0, 8)} at ${found.at}: ${cut(found.lastMessage ?? "(no message yet)", 120)}`,
      ),
    ],
    SECTION_CHARACTERS.others,
  );
}

export interface HandoverInput {
  readonly sessionId: string;
  readonly agentId: string | null;
  readonly worktree: string;
  readonly checkpoints: readonly SessionCheckpoint[];
  readonly workstream: { snapshot: WorkstreamSnapshot; freshness: WorkstreamFreshness } | null;
  /** The open work lines the prompt hook shows, headline first. */
  readonly work: readonly string[];
  readonly now?: number;
}

/** The handover block, or null when there is nothing to hand over. */
export function handoverBlock(input: HandoverInput): string | null {
  const resume = checkpointToResume(input.checkpoints, input);
  const sections = [
    ...(resume === null ? [] : [leftOffLines(resume, input.sessionId)]),
    ...(input.workstream === null
      ? []
      : [workstreamLines(input.workstream.snapshot, input.workstream.freshness)]),
    ...(input.work.length === 0 ? [] : [fitted(input.work, SECTION_CHARACTERS.work)]),
    otherSessionLines(
      input.checkpoints,
      { sessionId: input.sessionId, agentId: input.agentId, now: input.now ?? Date.now() },
      resume,
    ),
  ].filter((lines) => lines.length > 0);
  if (sections.length === 0) return null;
  const text = [
    "Lervo handover:",
    ...sections.map((lines) => lines.join("\n")),
    HANDOVER_CLOSING,
  ].join("\n\n");
  const chars = [...text];
  return chars.length <= HANDOVER_CHARACTERS
    ? text
    : `${chars.slice(0, HANDOVER_CHARACTERS - 1).join("")}…`;
}
