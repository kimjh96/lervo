/**
 * Whether an anchor still names current state (Lervo ADE rooms, "Turns that waited, and anchors
 * that moved"): a pull request and the commit a message named, a plan item, a release tag, or a
 * file and its content hash. A room batch marks what moved before the agent reads it, and ADR-0693
 * memory delivery marks a stale entry the same way. The check reads live state only through
 * probes, and never passes what it could not finish: such an anchor is `unverified`, with a reason.
 */
import type { PlanItem } from "./plan-ledger.js";

export type Anchor =
  | {
      readonly kind: "pull_request";
      readonly repository: string;
      readonly number: number;
      /** The commit the text named, never a claimed head: a base or merge commit looks the same. */
      readonly commit?: string;
      /** A bare `#N`, which is a pull request only when the forge says so. */
      readonly bare?: true;
    }
  | { readonly kind: "plan_item"; readonly itemId: string }
  | { readonly kind: "tag"; readonly name: string; readonly commit?: string }
  | { readonly kind: "file"; readonly path: string; readonly sha256: string };

/**
 * The checks on one commit of a pull request (ADR-0696, `ci_completed`): the anchor's `commit`
 * when it names one, else the pull request's current head. Absent until a probe reads checks.
 */
export interface PullRequestCiSummary {
  /** The commit the checks ran on. */
  readonly headSha: string;
  /** How many checks the forge reports on it; none yet right after a push. */
  readonly checkCount: number;
  /**
   * Whether every check finished, passed or failed: no check run is unfinished and no commit
   * status is `PENDING` or `EXPECTED`. False when there are none.
   */
  readonly allCompleted: boolean;
  /** Once all finished: `failure` if any did not pass, else `success`; null before. */
  readonly conclusion: "success" | "failure" | null;
}

/** A pull request as the forge reports it now. */
export interface PullRequestNow {
  readonly state: "open" | "merged" | "closed";
  readonly head: string;
  readonly mergeCommit?: string;
  /** Whether the commit the anchor named is on the pull request's branch; null when not asked. */
  readonly commitOnBranch: boolean | null;
  /**
   * The checks on the commit a `ci_completed` wait names. Read for an open pull request only, so
   * absent otherwise; null when the forge's answer could not be read as checks, such as for a
   * commit a force-push removed.
   */
  readonly ci?: PullRequestCiSummary | null;
}

export type AnchorNow =
  | { readonly kind: "pull_request"; readonly pullRequest: PullRequestNow }
  | {
      readonly kind: "plan_item";
      readonly itemId: string;
      readonly state: PlanItem["state"];
      readonly supersededBy?: string;
      readonly reason?: string;
    }
  | { readonly kind: "tag"; readonly commit: string | null }
  | { readonly kind: "file"; readonly sha256: string | null };

/**
 * Why a check did not finish. `forge_unavailable` means Lervo cannot use the forge here at all (no
 * `gh`, or no credentials), which the caller reports once rather than per anchor.
 */
export type UnverifiedReason =
  | "timeout"
  | "forge_unreachable"
  | "forge_unavailable"
  | "ambiguous"
  | "not_found"
  | "over_limit"
  /** A probe failed in a way it did not name, such as a git error. */
  | "unreadable";

export type AnchorState =
  | {
      readonly verdict: "current" | "moved" | "closed";
      readonly anchor: Anchor;
      readonly now: AnchorNow;
      readonly checkedAtMs: number;
    }
  | {
      readonly verdict: "unverified";
      readonly anchor: Anchor;
      readonly reason: UnverifiedReason;
      readonly checkedAtMs: number;
    };

/** A probe that could not answer, and why. */
export class AnchorProbeError extends Error {
  constructor(
    readonly reason: "forge_unreachable" | "forge_unavailable",
    options?: ErrorOptions,
  ) {
    super(reason, options);
    this.name = "AnchorProbeError";
  }
}

/** How the check reads live state. Each probe throws `AnchorProbeError` when it cannot answer. */
export interface AnchorProbes {
  /**
   * The pull request numbered `number`, or null when the number is an issue or names nothing.
   * `commit`, when given, is checked against the pull request's branch.
   */
  pullRequest(repository: string, number: number, commit?: string): Promise<PullRequestNow | null>;
  /** The plan items whose ID starts with `prefix`. */
  planItems(prefix: string): Promise<readonly PlanItem[]>;
  /** The commit the tag points at, or null when there is no such tag. */
  tag(name: string): Promise<string | null>;
  /** The SHA-256 of the file's content, or null when the path is gone. */
  fileSha256(path: string): Promise<string | null>;
}

export interface AnchorCheckOptions {
  readonly probes: AnchorProbes;
  readonly now?: () => number;
  /** Each probe's limit; past it, the anchor is `unverified` (`timeout`). */
  readonly probeLimitMs?: number;
  /** The whole call's limit. */
  readonly callLimitMs?: number;
  /** How long a verdict, `unverified` included, is reused. */
  readonly cacheMs?: number;
}

export const ANCHOR_LIMIT = 16;
const PROBE_LIMIT_MS = 5_000;
const CALL_LIMIT_MS = 10_000;
const CACHE_MS = 60_000;
const CACHE_ENTRIES = 512;

/** A verdict, or no verdict at all for an anchor that names nothing, such as an issue number. */
type Checked = AnchorState | null;

/** One anchor's check, in flight or done, and when it started. */
interface CacheEntry {
  readonly startedMs: number;
  readonly checked: Promise<Checked>;
}

/**
 * Checks anchors against live state, at most `ANCHOR_LIMIT` per call; the rest are `unverified`
 * (`over_limit`). Probes run concurrently. An anchor that names nothing is left out: a bare `#N`
 * that is an issue, and a version string with no tag and no commit.
 */
export function createAnchorChecker(
  options: AnchorCheckOptions,
): (anchors: readonly Anchor[]) => Promise<AnchorState[]> {
  const now = options.now ?? Date.now;
  const probeLimit = options.probeLimitMs ?? PROBE_LIMIT_MS;
  const callLimit = options.callLimitMs ?? CALL_LIMIT_MS;
  const cacheMs = options.cacheMs ?? CACHE_MS;
  const cache = new Map<string, CacheEntry>();

  /**
   * The check of one anchor: the one in flight or still fresh, else a new one. A result is kept,
   * from when its check started, for `cacheMs`, whatever it was: a verdict, `unverified`, or
   * nothing, so a tag made later, or a pull request opened later, is found once that time passed.
   * Calls made at once share one probe.
   */
  const checkOf = (anchor: Anchor, key: string): Promise<Checked> => {
    const hit = cache.get(key);
    if (hit !== undefined && now() - hit.startedMs < cacheMs) return hit.checked;
    // The shared probe runs under the probe's own limit, never under what is left of the call
    // that happened to start it: an early timeout would be kept for every later call.
    const checked = within(probeLimit, () => checkOne(anchor, options.probes, now)).catch(
      (error: unknown) => unverified(anchor, reasonOf(error), now()),
    );
    cache.delete(key);
    cache.set(key, { startedMs: now(), checked });
    if (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value as string);
    return checked;
  };

  return async (anchors) => {
    const distinct = [...new Map(anchors.map((anchor) => [anchorKey(anchor), anchor])).values()];
    const started = now();
    const results = await Promise.all(
      distinct.map(async (anchor, index): Promise<Checked> => {
        if (index >= ANCHOR_LIMIT) return unverified(anchor, "over_limit", started);
        const limit = Math.max(0, Math.min(probeLimit, callLimit - (now() - started)));
        // A check another call started keeps its own limit; this call waits no longer than its own.
        return within(limit, () => checkOf(anchor, anchorKey(anchor))).catch((error: unknown) =>
          unverified(anchor, reasonOf(error), now()),
        );
      }),
    );
    return results.filter((result): result is AnchorState => result !== null);
  };
}

/** One anchor's identity, so a call checks it once and the cache finds it. */
export function anchorKey(anchor: Anchor): string {
  switch (anchor.kind) {
    case "pull_request":
      return `pr:${anchor.repository}#${anchor.number}@${anchor.commit ?? ""}`;
    case "plan_item":
      return `plan:${anchor.itemId}`;
    case "tag":
      return `tag:${anchor.name}@${anchor.commit ?? ""}`;
    case "file":
      return `file:${anchor.path}@${anchor.sha256}`;
  }
}

async function checkOne(anchor: Anchor, probes: AnchorProbes, now: () => number): Promise<Checked> {
  switch (anchor.kind) {
    case "pull_request": {
      const pullRequest = await probes.pullRequest(anchor.repository, anchor.number, anchor.commit);
      if (pullRequest === null)
        return anchor.bare === true ? null : unverified(anchor, "not_found", now());
      const named = anchor.commit;
      const verdict =
        pullRequest.state !== "open"
          ? "closed"
          : named === undefined || sameCommit(pullRequest.head, named)
            ? "current"
            : "moved";
      return { verdict, anchor, now: { kind: "pull_request", pullRequest }, checkedAtMs: now() };
    }
    case "plan_item": {
      const items = await probes.planItems(anchor.itemId);
      if (items.length !== 1)
        return unverified(anchor, items.length === 0 ? "not_found" : "ambiguous", now());
      const item = items[0] as PlanItem;
      const verdict =
        item.state === "superseded"
          ? "moved"
          : item.state === "done" || item.state === "cancelled"
            ? "closed"
            : "current";
      return {
        verdict,
        anchor,
        now: {
          kind: "plan_item",
          itemId: item.itemId,
          state: item.state,
          ...(item.closed?.supersededBy == null ? {} : { supersededBy: item.closed.supersededBy }),
          ...(item.closed === null ? {} : { reason: item.closed.reason }),
        },
        checkedAtMs: now(),
      };
    }
    case "tag": {
      const commit = await probes.tag(anchor.name);
      // A version string with no tag is text, not a deleted tag.
      if (commit === null && anchor.commit === undefined) return null;
      const verdict =
        commit === null
          ? "closed"
          : anchor.commit === undefined || sameCommit(commit, anchor.commit)
            ? "current"
            : "moved";
      return { verdict, anchor, now: { kind: "tag", commit }, checkedAtMs: now() };
    }
    case "file": {
      const sha256 = await probes.fileSha256(anchor.path);
      const verdict = sha256 === null ? "closed" : sha256 === anchor.sha256 ? "current" : "moved";
      return { verdict, anchor, now: { kind: "file", sha256 }, checkedAtMs: now() };
    }
  }
}

/** Whether a full commit ID is the one an abbreviated one names. */
function sameCommit(full: string, named: string): boolean {
  return full.toLowerCase().startsWith(named.toLowerCase());
}

function unverified(anchor: Anchor, reason: UnverifiedReason, checkedAtMs: number): AnchorState {
  return { verdict: "unverified", anchor, reason, checkedAtMs };
}

class ProbeTimeout extends Error {}

function reasonOf(error: unknown): UnverifiedReason {
  if (error instanceof ProbeTimeout) return "timeout";
  if (error instanceof AnchorProbeError) return error.reason;
  return "unreadable";
}

/** Runs `work`, or fails with a timeout once `limitMs` passes; a late answer is ignored. */
function within<T>(limitMs: number, work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ProbeTimeout()), limitMs);
    timer.unref?.();
    work().then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
