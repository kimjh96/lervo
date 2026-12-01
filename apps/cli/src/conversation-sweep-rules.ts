// The rules that decide whether a conversation is finished and its worktree can go
// (ADR-0695, "The core decides, without a declaration"). They read facts the sweep gathered and
// touch nothing, so every rule is tested without Git, GitHub, or a process table.

/**
 * The version of these rules. A sweep records it in its report, and a resident whose rules are
 * older than the report's skips the sweep, so an older CLI never removes a worktree a newer one
 * keeps. Raise it with every change that could remove a worktree the previous rules kept.
 */
export const SWEEP_RULES_VERSION = 1;

/** How long a conversation an agent started rests after its last turn before it can go. */
export const AGENT_QUIET_MS = 60 * 60 * 1000;
/** How long a top-level conversation the owner started rests, since the owner may come back. */
export const OWNER_QUIET_MS = 7 * 24 * 60 * 60 * 1000;
/** How long a conversation with no pull request rests when everything is in the default branch. */
export const NO_PULL_REQUEST_QUIET_MS = 24 * 60 * 60 * 1000;
/** How long an owed answer keeps a conversation open before it is listed as `answer_owed`. */
export const ANSWER_OWED_MS = 7 * 24 * 60 * 60 * 1000;

/** Why a finished conversation is kept and listed for the owner instead of removed. */
export type KeepReason =
  | "uncommitted_changes"
  | "unpushed_commits"
  | "reflog_only_commits"
  | "operation_in_progress"
  | "worktree_refs"
  | "ignored_files"
  | "answer_owed";

/** The state of a conversation's pull requests, across every branch of the conversation. */
export type PullRequests =
  /** Every pull request of its branches is merged or closed. */
  | "done"
  /** At least one is open. */
  | "open"
  /** None of its branches has a pull request. */
  | "none"
  /** `gh` was missing or failed, so the sweep judges by the default branch alone (`main_only`). */
  | "unknown";

/** What the sweep found about one conversation and its worktree. */
export interface ConversationFacts {
  /** Started by the owner at the top level, rather than by an agent. */
  ownerTopLevel: boolean;
  /** When its lead ran `lervo workspace done`, if it did. */
  doneAt: string | null;
  /** When its last turn ended, or null when no turn is known. */
  lastTurnEndedAt: string | null;
  pullRequests: PullRequests;
  /** Whether `HEAD` and every branch of the conversation are in the default branch. */
  allInDefaultBranch: boolean;
  /** A session runs: a launch with no recorded end while a live `application_serve` exists. */
  sessionRunning: boolean;
  /** The ADE shows the conversation. */
  shown: boolean;
  /** The core's routing state has a running turn or a waiting delivery for it. */
  routed: boolean;
  /** When the oldest answer still owed in it was asked, if any. */
  answerOwedSince: string | null;
  /** Locked with `git worktree lock`. */
  locked: boolean;
  worktree: {
    /** A tracked change, or an untracked file Git does not ignore. */
    uncommitted: boolean;
    /** `HEAD` or a branch holds a commit no remote-tracking ref or default branch holds. */
    unpushed: boolean;
    /** The worktree's own `HEAD` reflog reaches a commit no branch or remote ref holds. */
    reflogOnly: boolean;
    /** A rebase, merge, cherry-pick, revert, or bisect is in progress. */
    operationInProgress: boolean;
    /** A ref under `refs/worktree/`. */
    worktreeRefs: boolean;
    /** Ignored files that cannot be rebuilt (see `rebuildableIgnoredPath`). */
    unrebuildableIgnored: number;
  };
}

/** What the sweep does with a conversation. */
export type Judgment =
  /**
   * It is not finished yet, or someone uses it; a later sweep looks again. `until` is when time
   * alone may finish it (epoch milliseconds), and `outside` says that it waits on state outside
   * this host, such as a pull request or the default branch, which only GitHub or a fetch changes.
   * `stoppable` says that only a resting session holds it, which the ADE may stop.
   */
  | { kind: "wait"; until?: number; outside?: boolean; stoppable?: boolean }
  /** Never swept and never listed, as a locked worktree. */
  | { kind: "skip" }
  /** Finished, but something in it cannot be recovered; listed for the owner. */
  | { kind: "keep"; reason: KeepReason }
  /** Finished, and everything in it can be recovered. */
  | { kind: "remove" };

const WAIT: Judgment = { kind: "wait" };
const OUTSIDE: Judgment = { kind: "wait", outside: true };

/** When the conversation will have been quiet for `ms`, or null when it already has. */
function quietUntil(facts: ConversationFacts, now: number, ms: number): number | null {
  if (facts.lastTurnEndedAt === null) return null;
  const ended = Date.parse(facts.lastTurnEndedAt);
  // A time that does not parse never counts as quiet, and no time finishes it.
  if (!Number.isFinite(ended)) return Number.POSITIVE_INFINITY;
  return now - ended >= ms ? null : ended + ms;
}

const waitUntil = (until: number): Judgment =>
  Number.isFinite(until) ? { kind: "wait", until } : WAIT;

/** The first check of the worktree's recoverability that fails, in the order the ADR lists. */
function unrecoverable(worktree: ConversationFacts["worktree"]): KeepReason | null {
  if (worktree.uncommitted) return "uncommitted_changes";
  if (worktree.unpushed) return "unpushed_commits";
  if (worktree.reflogOnly) return "reflog_only_commits";
  if (worktree.operationInProgress) return "operation_in_progress";
  if (worktree.worktreeRefs) return "worktree_refs";
  if (worktree.unrebuildableIgnored > 0) return "ignored_files";
  return null;
}

/** Decides what a sweep does with one conversation at `now` (epoch milliseconds). */
export function judgeConversation(facts: ConversationFacts, now: number): Judgment {
  if (facts.locked) return { kind: "skip" };
  // Someone uses it: the owner's eyes or the room.
  if (facts.shown || facts.routed) return WAIT;
  // A running session holds a conversation that is otherwise finished and recoverable; the ADE
  // may stop it (ADR-0695, "Stopping a resting session").
  if (facts.sessionRunning) {
    const otherwise = judgeConversation({ ...facts, sessionRunning: false }, now);
    if (otherwise.kind === "remove") return { kind: "wait", stoppable: true };
    // A wait keeps its deadlines; nothing is listed for the owner while a session runs.
    return otherwise.kind === "wait" ? otherwise : WAIT;
  }
  if (facts.answerOwedSince !== null) {
    const asked = Date.parse(facts.answerOwedSince);
    if (!Number.isFinite(asked)) return WAIT;
    return now - asked >= ANSWER_OWED_MS
      ? { kind: "keep", reason: "answer_owed" }
      : waitUntil(asked + ANSWER_OWED_MS);
  }
  const quiet = facts.doneAt !== null ? 0 : facts.ownerTopLevel ? OWNER_QUIET_MS : AGENT_QUIET_MS;
  const rested = quietUntil(facts, now, quiet);
  if (rested !== null) return waitUntil(rested);
  switch (facts.pullRequests) {
    case "open":
      return OUTSIDE;
    case "done":
      break;
    case "none":
    case "unknown": {
      // Without a pull request to show the work landed, only the default branch does.
      if (!facts.allInDefaultBranch) return OUTSIDE;
      const settled = quietUntil(facts, now, NO_PULL_REQUEST_QUIET_MS);
      if (settled !== null) return waitUntil(settled);
      break;
    }
  }
  const reason = unrecoverable(facts.worktree);
  return reason === null ? { kind: "remove" } : { kind: "keep", reason };
}

/** How long a sweep that saw a conversation wait on outside state waits at most to look again. */
export const OUTSIDE_RECHECK_MS = 6 * 60 * 60 * 1000;

/**
 * The sweep's `nextCheckAt`: the earliest time a waiting conversation may finish by time alone,
 * and, while any waits on outside state, at most `startedAt` plus 6 hours (ADR-0695, "When they
 * call it"). Null when nothing waits on either.
 */
export function nextCheckAt(judgments: readonly Judgment[], startedAt: number): number | null {
  let next: number | null = null;
  for (const judgment of judgments) {
    if (judgment.kind !== "wait") continue;
    const outside = judgment.outside === true ? startedAt + OUTSIDE_RECHECK_MS : undefined;
    for (const at of [judgment.until, outside])
      if (at !== undefined && (next === null || at < next)) next = at;
  }
  return next;
}

/** Directories whose contents a build or an install writes again. */
const REBUILT_DIRECTORIES = new Set([
  "node_modules",
  "target",
  "dist",
  "build",
  "coverage",
  ".turbo",
]);
/** Paths under which every file is generated: Tauri's schemas and the bundled sidecars. */
const REBUILT_PREFIXES = [
  ["src-tauri", "gen"],
  ["src-tauri", "binaries"],
] as const;
/** Lervo's own state in a worktree; the workstream file is judged on its own. */
const LERVO_REBUILT = new Set(["data", "run", "state"]);
/** The worktree's workstream snapshot, which the sweep keeps or finds in the project's store. */
export const WORKSTREAM_FILE = ".lervo/state/workstreams/current.json";
/** Claude Code's local settings, which Lervo writes for a hosted session. */
export const LOCAL_SETTINGS_FILE = ".claude/settings.local.json";

/**
 * Whether an ignored file can be rebuilt, judged by its own path relative to the worktree, never
 * by its top-level directory. `.claude/settings.local.json` counts only when its bytes equal what
 * the core writes, which the caller tells with `localSettingsAreLervos`, because the owner may
 * have added permissions there (invariant 5). The workstream file counts, since the sweep keeps
 * it or finds it in the project's store before it removes the worktree.
 */
export function rebuildableIgnoredPath(path: string, localSettingsAreLervos: boolean): boolean {
  const parts = path.split("/").filter((part) => part !== "");
  if (path === LOCAL_SETTINGS_FILE) return localSettingsAreLervos;
  if (parts.at(-1)?.endsWith(".tsbuildinfo") === true) return true;
  if (parts[0] === ".lervo" && parts[1] !== undefined && LERVO_REBUILT.has(parts[1])) return true;
  // The file's own name is not a directory that a build writes.
  if (parts.slice(0, -1).some((part) => REBUILT_DIRECTORIES.has(part))) return true;
  return REBUILT_PREFIXES.some(([first, second]) =>
    parts.some(
      (part, index) => part === first && parts[index + 1] === second && index + 2 < parts.length,
    ),
  );
}
