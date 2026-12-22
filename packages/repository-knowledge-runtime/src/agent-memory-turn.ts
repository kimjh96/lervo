import { execFile } from "@lervo/bounded-process";

import type { QueuedAgentMemoryTurn } from "./agent-memory-queue.js";
import { extractPracticeSteps } from "./practice-transcript.js";
import { readVerifiedTerminalTranscript } from "./terminal-skill-transcript.js";

/** What Lervo reads of one agent turn from its own verified transcript range, without an AI. */
export interface AgentMemoryTurnRead {
  /**
   * The turn's verification steps (ADR-0693 decision 4): every one passed, any failed, none ran,
   * or some ran without an outcome that says.
   */
  checks: "passed" | "failed" | "none" | "unknown";
  /**
   * The turn's own reverts: each revert commit, lowercase, with the commit it undoes as Git wrote
   * it (full, or abbreviated by `git revert --reference`). A pair stands only when the undone
   * commit is an ancestor of the revert; a revert the same turn reverted again cancels out.
   */
  reverts: { revert: string; reverted: string }[];
}

const COMMIT_LIMIT = 32;

function git(root: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolveRun) => {
    execFile(
      "git",
      args,
      { cwd: root, timeout: 10_000, maxBuffer: 4 * 1024 * 1024 },
      (error, out) => resolveRun({ ok: error === null, out: String(out) }),
    );
  });
}

const REVERT_LINE = /This reverts (?:commit )?([0-9a-fA-F]{7,40})\b/gu;
/** Commits whose committer time falls this far outside the turn still count as its own. */
const CLOCK_SKEW_MS = 60_000;

/**
 * The turn's own commits, newest first and bounded, and the reverts among them. Only commits on
 * the branch the turn ended on that descend from where it started, committed within the turn's
 * span, count: a branch switch, a reset, or commits pulled in from others are not the turn's.
 */
export async function turnCommits(
  root: string,
  turn: QueuedAgentMemoryTurn,
): Promise<{ commits: string[]; reverts: AgentMemoryTurnRead["reverts"] }> {
  const none = { commits: [], reverts: [] };
  const { revisionBefore: before, revisionAfter: after } = turn;
  if (before === null || after === null || before === after) return none;
  if (!(await git(root, ["merge-base", "--is-ancestor", before, after])).ok) return none;
  const log = await git(root, [
    "log",
    `--max-count=${COMMIT_LIMIT}`,
    "--format=%H%x00%ct%x00%B%x01",
    `${before}..${after}`,
  ]);
  if (!log.ok) return none;
  const started = Date.parse(turn.startedAt) - CLOCK_SKEW_MS;
  const ended = Date.parse(turn.enqueuedAt) + CLOCK_SKEW_MS;
  const commits: string[] = [];
  const pairs: AgentMemoryTurnRead["reverts"] = [];
  for (const record of log.out.split("\u0001")) {
    const [sha, seconds = "", body = ""] = record.trim().split("\u0000");
    if (sha === undefined || !/^[a-f0-9]{40}$/u.test(sha)) continue;
    const at = Number(seconds) * 1000;
    if (!(at >= started && at <= ended)) continue;
    commits.push(sha);
    for (const match of body.matchAll(REVERT_LINE))
      pairs.push({ revert: sha, reverted: match[1]!.toLowerCase() });
  }
  const standing: AgentMemoryTurnRead["reverts"] = [];
  for (const pair of pairs)
    if ((await git(root, ["merge-base", "--is-ancestor", pair.reverted, pair.revert])).ok)
      standing.push(pair);
  // A revert this turn reverted again undid nothing in the end; the pair that reverts it stays,
  // and wakes whatever that revert put to rest in an earlier turn.
  return {
    commits,
    reverts: standing.filter(
      (pair) => !standing.some((other) => sameCommit(other.reverted, pair.revert)),
    ),
  };
}

/** Whether two commit IDs, either possibly abbreviated, name the same commit. */
export function sameCommit(left: string, right: string): boolean {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  return a.length >= 7 && b.length >= 7 && (a.startsWith(b) || b.startsWith(a));
}

function checksOf(
  steps: readonly { verification: boolean; outcome: string }[],
): AgentMemoryTurnRead["checks"] {
  const checks = steps.filter((step) => step.verification);
  if (checks.length === 0) return "none";
  if (checks.some((step) => step.outcome === "failed")) return "failed";
  return checks.every((step) => step.outcome === "passed") ? "passed" : "unknown";
}

/**
 * Reads `turn` from its transcript; null when the range cannot be verified, so nothing is guessed
 * from a transcript that moved. Only its checks and its reverts are read: no AI reads the turn
 * (ADR-0701), so its words are not kept.
 */
export async function readAgentMemoryTurn(input: {
  root: string;
  turn: QueuedAgentMemoryTurn;
}): Promise<AgentMemoryTurnRead | null> {
  const { turn } = input;
  const transcript = await readVerifiedTerminalTranscript({
    provider: turn.provider,
    providerSessionDigest: turn.providerSessionDigest,
    providerTurnDigest: null,
    contextEventId: turn.contextEventId,
    turnEventId: turn.contextEventId,
    start: turn.start,
    end: turn.end,
    enqueuedAt: turn.enqueuedAt,
    repositoryRevision: turn.revisionAfter,
  });
  if (transcript.status !== "observed") return null;
  const extracted = extractPracticeSteps(transcript.entries, input.root);
  const history = await turnCommits(input.root, turn);
  return { checks: checksOf(extracted.steps), reverts: history.reverts };
}
