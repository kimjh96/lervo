// Closing the worktrees agents made inside their places (ADR-0962). An agent makes one for each task
// and goes on in the same place, so no close of a conversation ever reaches them. One goes when its
// work landed, nothing used it for a day, and it holds nothing its removal cannot keep.
import type { HostedPlace } from "./hosted-launch-records.js";
import { UNUSED_PLACE_REST_MS } from "./unused-agent-places.js";

export interface InnerWorktreeLimits {
  /** How long nothing may have used a worktree before it closes. */
  readonly restMs: number;
  /** How long after its start a pass still begins to look at another one. */
  readonly passMs: number;
}

export const INNER_WORKTREE_LIMITS: InnerWorktreeLimits = {
  restMs: UNUSED_PLACE_REST_MS,
  // Half of what a pass may take at all (`resting-output-passes.ts`), so none is stopped in a removal.
  passMs: 15 * 60 * 1000,
};

/** A registered worktree strictly inside a place, and whose place it is. */
export interface InnerWorktree {
  readonly repositoryRoot: string;
  readonly worktree: string;
  /** The place it is in. */
  readonly place: string;
  readonly owner: HostedPlace;
}

/** What is kept of a worktree that can go. */
export interface InnerRemoval {
  readonly carry: readonly string[];
  readonly commits: readonly string[];
}

export interface InnerWorktreePort {
  /**
   * Every one on this host, those of one place together and one inside another before it. `unowned`
   * counts those in places nothing says whose they are, `unread` the projects that did not read.
   */
  worktrees(): Promise<{
    readonly worktrees: readonly InnerWorktree[];
    readonly unowned: number;
    readonly unread: number;
  }>;
  /** Tells whether a process works in a worktree, from one reading of the process table. */
  processes(): Promise<(worktree: string) => boolean>;
  /** Whether the default branch holds everything its `HEAD` does. */
  landed(inner: InnerWorktree): Promise<boolean>;
  /** The last sign of use. */
  usedAt(worktree: string): Promise<number>;
  /** What its removal keeps, or why it stays. */
  removal(worktree: string): Promise<InnerRemoval | string>;
  /** Records what brings it back and removes it; a text says why it stayed. */
  remove(inner: InnerWorktree, removal: InnerRemoval): Promise<string | null>;
  now(): number;
}

export interface InnerWorktreeOutcome {
  readonly removed: number;
  /** Those left alone, by why: their work has not landed, a process works there, or a recent use. */
  readonly unlanded: number;
  readonly inUse: number;
  readonly recent: number;
  /** Those that landed and rested, and stay because of what they hold, by reason. */
  readonly kept: Readonly<Record<string, number>>;
  readonly unowned: number;
  /** Worktrees and projects that could not be read. */
  readonly unread: number;
  /** Those the pass had no time left for. */
  readonly waiting: number;
  /** When another pass can close more, in milliseconds since the epoch; null when none can. */
  readonly restsAt: number | null;
}

type Became =
  "removed" | "unlanded" | "inUse" | { readonly recentUntil: number } | { readonly kept: string };

async function closeOne(
  port: InnerWorktreePort,
  inner: InnerWorktree,
  works: (worktree: string) => boolean,
  restMs: number,
): Promise<Became> {
  const { worktree } = inner;
  if (works(worktree)) return "inUse";
  if (!(await port.landed(inner))) return "unlanded";
  // A time ahead of the clock counts as now, so that none is waited for longer than the rest.
  const usedAt = Math.min(await port.usedAt(worktree), port.now());
  if (port.now() - usedAt < restMs) return { recentUntil: usedAt + restMs };
  const removal = await port.removal(worktree);
  if (typeof removal === "string") return { kept: removal };
  // Asked again right before: the ones before it, and the looks, may have taken a while.
  if ((await port.processes())(worktree)) return "inUse";
  const stayed = await port.remove(inner, removal);
  return stayed === null ? "removed" : { kept: stayed };
}

/** One pass over every worktree inside a place. What cannot be read is left and counted. */
export async function closeInnerWorktrees(
  port: InnerWorktreePort,
  limits: InnerWorktreeLimits = INNER_WORKTREE_LIMITS,
): Promise<InnerWorktreeOutcome> {
  const startedAt = port.now();
  const { worktrees, unowned, unread } = await port.worktrees();
  const count = { removed: 0, unlanded: 0, inUse: 0, recent: 0, unowned, unread, waiting: 0 };
  const kept: Record<string, number> = {};
  let restsAt: number | null = null;
  const works = await port.processes();
  for (const inner of worktrees) {
    if (port.now() - startedAt >= limits.passMs) {
      count.waiting += 1;
      restsAt = port.now();
      continue;
    }
    const became = await closeOne(port, inner, works, limits.restMs).catch(() => null);
    if (became === null) count.unread += 1;
    else if (typeof became === "string") count[became] += 1;
    else if ("kept" in became) kept[became.kept] = (kept[became.kept] ?? 0) + 1;
    else {
      count.recent += 1;
      restsAt = Math.min(became.recentUntil, restsAt ?? became.recentUntil);
    }
  }
  return { ...count, kept, restsAt };
}
