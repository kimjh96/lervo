// The agent's own working state, restored at the top of every provider `SessionStart` (ADR-0726
// decision 0): what it was doing, its plan checked for freshness, its open work, and its other
// live sessions. It reads as the agent's own state and intent, so after compaction or a restart
// the agent resumes the step it was on without being told; it is not a note from anyone else.
// Everything here is a local read; nothing calls an AI.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { WorkstreamSnapshot } from "@lervo/schemas";

import { isLiveCheckpoint, type SessionCheckpoint } from "./session-checkpoint.js";
import {
  RESUME_WORDS,
  type ResumeLanguage,
  type ResumeSource,
  type ResumeWords,
} from "./session-resume-words.js";

const run = promisify(execFile);

/** The restored state's own share of the start context, apart from the base and the room block. */
export const RESUME_CHARACTERS = 3_000;
const SECTION_CHARACTERS = { leftOff: 1_000, workstream: 950, work: 600, others: 300 } as const;
const ITEM_CHARACTERS = 240;
function cut(text: string, characters: number): string {
  const chars = [...text.replace(/\s+/gu, " ").trim()];
  return chars.length <= characters
    ? chars.join("")
    : `${chars.slice(0, characters - 1).join("")}…`;
}

/** Lines while they fit in `characters`; the rest are counted, never silently left out. */
function fitted(lines: readonly string[], characters: number, words: ResumeWords): string[] {
  const kept: string[] = [];
  let used = 0;
  for (const [index, line] of lines.entries()) {
    if (used + line.length + 1 > characters) {
      kept.push(words.more(lines.length - index));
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

function leftOffLines(
  checkpoint: SessionCheckpoint,
  sessionId: string,
  words: ResumeWords,
): string[] {
  const when =
    checkpoint.sessionId !== sessionId
      ? words.when.previous(checkpoint.sessionId.slice(0, 8))
      : checkpoint.trigger === "pre_compact"
        ? words.when.compacted
        : words.when.turnEnd;
  const lines = [words.doing(when, checkpoint.at)];
  if (checkpoint.lastMessage !== null) lines.push(words.said(cut(checkpoint.lastMessage, 600)));
  if (checkpoint.commands.length > 0)
    lines.push(
      words.ran(
        checkpoint.commands
          .map((command) => `\`${command.text}\` (${words.status[command.status]})`)
          .join("; "),
      ),
    );
  if (checkpoint.background.length > 0)
    lines.push(words.background(checkpoint.background.map((text) => `\`${text}\``).join("; ")));
  if (checkpoint.records.length > 0) lines.push(words.records(checkpoint.records.join(", ")));
  return fitted(lines, SECTION_CHARACTERS.leftOff, words);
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

function workstreamLines(
  snapshot: WorkstreamSnapshot,
  freshness: WorkstreamFreshness,
  words: ResumeWords,
): string[] {
  const moved = [
    ...(freshness.commitsSince !== null && freshness.commitsSince > 0
      ? [words.commitsSince(freshness.commitsSince)]
      : []),
    ...(freshness.commitsSince === null ? [words.headUnknown] : []),
    ...(freshness.workChangedSince > 0 ? [words.workChanged(freshness.workChangedSince)] : []),
  ];
  const lines = [
    words.plan(
      snapshot.revision,
      moved.length === 0 ? words.current : words.stale(moved.join("; ")),
      cut(snapshot.title, 200),
    ),
    words.objective(cut(snapshot.objective, ITEM_CHARACTERS)),
    ...snapshot.nextActions.map((action, index) =>
      words.next(index + 1, cut(action, ITEM_CHARACTERS)),
    ),
    ...snapshot.blockers.map((blocker) => words.blocker(cut(blocker, ITEM_CHARACTERS))),
    ...(snapshot.pendingDecisions ?? []).map((decision) =>
      words.decision(cut(decision.question, ITEM_CHARACTERS)),
    ),
  ];
  return fitted(lines, SECTION_CHARACTERS.workstream, words);
}

function otherSessionLines(
  checkpoints: readonly SessionCheckpoint[],
  input: { sessionId: string; agentId: string | null; now: number },
  shown: SessionCheckpoint | null,
  words: ResumeWords,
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
      words.others,
      ...others.map((found) =>
        words.other(
          found.sessionId.slice(0, 8),
          found.at,
          cut(found.lastMessage ?? words.nothingYet, 120),
          found.records.join(", "),
        ),
      ),
    ],
    SECTION_CHARACTERS.others,
    words,
  );
}

export interface ResumeInput {
  readonly sessionId: string;
  /** Why the session starts: after compaction, on resume, or as a new or cleared session. */
  readonly source?: ResumeSource;
  /** The conversation's language; else the resumed checkpoint's, else English. */
  readonly language?: ResumeLanguage;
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
  // A language without words here, as from a newer release's checkpoint, reads as English.
  const words = RESUME_WORDS[input.language ?? resume?.language ?? "en"] ?? RESUME_WORDS.en;
  const sections = [
    ...(resume === null ? [] : [leftOffLines(resume, input.sessionId, words)]),
    ...(input.workstream === null
      ? []
      : [workstreamLines(input.workstream.snapshot, input.workstream.freshness, words)]),
    ...(input.work.length === 0 ? [] : [fitted(input.work, SECTION_CHARACTERS.work, words)]),
    otherSessionLines(
      input.checkpoints,
      { sessionId: input.sessionId, agentId: input.agentId, now },
      resume,
      words,
    ),
  ].filter((lines) => lines.length > 0);
  if (sections.length === 0) return null;
  const text = [
    words.heading[input.source ?? "startup"],
    ...sections.map((lines) => lines.join("\n")),
    words.closing,
  ].join("\n\n");
  const chars = [...text];
  return chars.length <= RESUME_CHARACTERS
    ? text
    : `${chars.slice(0, RESUME_CHARACTERS - 1).join("")}…`;
}
