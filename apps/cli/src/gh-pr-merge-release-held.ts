// ADR-0712, decision 5: an agent's `gh pr merge` while a CLI release is in flight. The provider's
// pre-tool hook reads the release signals that already hold knowledge publication merges (ADR-0686)
// and refuses a merge that does not name a release pull request, so `main` stays still while the
// release pull request merges and its tag is created. It keeps a private record of each refusal in
// the repository's Lervo state, which the attention report shows for a day as
// `gh_pr_merge_release_held`. A repository without the release workflows holds no merge.
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { sha256, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import {
  createGitHubKnowledgePublicationForge,
  readPrivateJsonFile,
  readReleaseMergeHold,
  writePrivateJsonFile,
  type ReleaseMergeHold,
} from "@lervo/repository-knowledge-runtime";

import { lookUpSessionAgent } from "./session-agent.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import { resolveTerminalRoots } from "./terminal-roots.js";

const execute = promisify(execFile);

/** How long reading the release signals may take; one that does not answer refuses the merge. */
export const RELEASE_HOLD_BUDGET_MS = 5000;
/** One private record per repository, beside the other knowledge hook records. */
export const GH_PR_MERGE_RELEASE_HELD = ".lervo/state/knowledge/gh-pr-merge-release-held.json";
/** How long an attempt stays in the record and in the attention report. */
export const GH_PR_MERGE_RELEASE_HELD_RETENTION_MS = 24 * 60 * 60 * 1000;
/** The newest attempts the record keeps. */
export const MAXIMUM_ATTEMPTS = 32;
const MAXIMUM_BYTES = 16 * 1024;
/** How long finding the agent and writing the record may add to the refusal. */
const RECORD_BUDGET_MS = 1000;
/** The remote whose base the signals read, as the release tooling pushes to it. */
const REMOTE = "origin";

export type GhPrMergeReleaseHeldReason = "release_in_flight" | "release_unreadable";

/**
 * One refused merge. It holds no command text, title, branch, or path, and the provider session
 * only as the sha256 the knowledge gate records.
 */
export interface GhPrMergeReleaseHeldAttempt {
  readonly at: string;
  readonly provider: TerminalIntegrationProvider;
  readonly sessionDigest: string;
  /** The session's agent from its launch record, or null when none names it or none reads. */
  readonly agentId: string | null;
  /** The pull request the merge named, or null when it named a branch or nothing. */
  readonly pullRequest: number | null;
  readonly reason: GhPrMergeReleaseHeldReason;
}

type MergeCall = Extract<TerminalKnowledgeCall, { kind: "action" }>;

/** The `gh pr merge` calls of a tool call that merge in this checkout's repository. */
export function checkoutMerges(calls: readonly TerminalKnowledgeCall[]): MergeCall[] {
  return calls.filter(
    (call): call is MergeCall =>
      call.kind === "action" && call.action === "merge" && call.otherRepository !== true,
  );
}

/** The base the release signals read: the remote's default branch, or `main` when none is set. */
async function remoteBase(directory: string): Promise<string> {
  try {
    const { stdout } = await execute(
      "git",
      ["symbolic-ref", "--quiet", "--short", `refs/remotes/${REMOTE}/HEAD`],
      { cwd: directory, timeout: 1000 },
    );
    const name = stdout.trim();
    return name.startsWith(`${REMOTE}/`) ? name.slice(REMOTE.length + 1) : "main";
  } catch {
    return "main";
  }
}

/** ADR-0686's signals for the checkout at `directory`; a failure or a timeout reads as unreadable. */
export async function readCheckoutReleaseHold(directory: string): Promise<ReleaseMergeHold> {
  const unreadable: ReleaseMergeHold = { hold: "release_unreadable", releasePullRequests: [] };
  return withinTerminalDeadline(performance.now() + RELEASE_HOLD_BUDGET_MS, async () =>
    readReleaseMergeHold({
      root: directory,
      target: { remote: REMOTE, baseBranch: await remoteBase(directory) },
      forge: createGitHubKnowledgePublicationForge({ repositoryRoot: directory }),
    }),
  ).catch(() => unreadable);
}

/**
 * Why the merges must not run, with the first merge that does not name a release pull request, or
 * null when they may. A clear repository lets every merge run; while a release is in flight only a
 * merge that names one of its pull requests runs; an unreadable signal refuses every merge.
 */
export function mergeRefusal(
  merges: readonly MergeCall[],
  hold: ReleaseMergeHold,
): { reason: GhPrMergeReleaseHeldReason; pullRequest: number | null } | null {
  if (merges.length === 0 || hold.hold === "clear") return null;
  const named = (merge: MergeCall) => merge.pullRequest ?? null;
  if (hold.hold === "release_unreadable")
    return { reason: "release_unreadable", pullRequest: named(merges[0]!) };
  const outside = merges.find(
    (merge) =>
      merge.pullRequest === undefined || !hold.releasePullRequests.includes(merge.pullRequest),
  );
  return outside === undefined
    ? null
    : { reason: "release_in_flight", pullRequest: named(outside) };
}

function attempt(value: unknown): GhPrMergeReleaseHeldAttempt | null {
  const entry = value as Record<string, unknown> | null;
  if (
    typeof entry?.at !== "string" ||
    Number.isNaN(Date.parse(entry.at)) ||
    (entry.provider !== "claude" && entry.provider !== "codex") ||
    typeof entry.sessionDigest !== "string" ||
    (entry.agentId !== null && typeof entry.agentId !== "string") ||
    (entry.pullRequest !== null && !Number.isSafeInteger(entry.pullRequest)) ||
    (entry.reason !== "release_in_flight" && entry.reason !== "release_unreadable")
  )
    return null;
  return {
    at: entry.at,
    provider: entry.provider,
    sessionDigest: entry.sessionDigest,
    agentId: entry.agentId,
    pullRequest: entry.pullRequest as number | null,
    reason: entry.reason,
  };
}

/**
 * The attempts of the last day in the repository at `root`, oldest first. A record that does not
 * read gives none; its attempts were refused all the same.
 */
export async function readGhPrMergeReleaseHeld(
  root: string,
  now: Date,
): Promise<GhPrMergeReleaseHeldAttempt[]> {
  const file = await readPrivateJsonFile(resolve(root, GH_PR_MERGE_RELEASE_HELD), MAXIMUM_BYTES);
  if (file.status !== "read") return [];
  const attempts = (file.value as { attempts?: unknown } | null)?.attempts;
  if (!Array.isArray(attempts)) return [];
  return attempts
    .map(attempt)
    .filter((entry): entry is GhPrMergeReleaseHeldAttempt => entry !== null)
    .filter(
      (entry) => now.getTime() - Date.parse(entry.at) <= GH_PR_MERGE_RELEASE_HELD_RETENTION_MS,
    );
}

/** Adds one attempt, keeping the newest of the last day. */
export async function recordGhPrMergeReleaseHeld(
  root: string,
  entry: GhPrMergeReleaseHeldAttempt,
): Promise<void> {
  const earlier = await readGhPrMergeReleaseHeld(root, new Date(entry.at));
  await writePrivateJsonFile(resolve(root, GH_PR_MERGE_RELEASE_HELD), {
    schemaVersion: 1,
    attempts: [...earlier, entry].slice(-MAXIMUM_ATTEMPTS),
  });
}

/**
 * Refuses a tool call whose merge must wait for the release, recording the attempt. The refusal
 * never waits on the record: a record that cannot be written in time is named in the reason, so
 * the miss stays visible (owner rule `rule_71ba2fb394f82b0827829cd2`).
 */
export async function refuseGhPrMergeReleaseHeld(input: {
  workingDirectory: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  environment: NodeJS.ProcessEnv;
  now: Date;
  refusal: { reason: GhPrMergeReleaseHeldReason; pullRequest: number | null };
}): Promise<string> {
  const recorded = await withinTerminalDeadline(performance.now() + RECORD_BUDGET_MS, async () => {
    const { evidenceRoot } = await resolveTerminalRoots(input.workingDirectory);
    // Read without counting a miss: a refusal delivers no memory, so it loses none.
    const lookup = await lookUpSessionAgent(
      input.provider,
      input.providerSessionId,
      input.environment,
    ).catch(() => ({ status: "unreadable" }) as const);
    await recordGhPrMergeReleaseHeld(evidenceRoot, {
      at: input.now.toISOString(),
      provider: input.provider,
      sessionDigest: sha256(input.providerSessionId),
      agentId: lookup.status === "agent" ? lookup.agent.agentId : null,
      pullRequest: input.refusal.pullRequest,
      reason: input.refusal.reason,
    });
    return true;
  }).catch(() => false);
  return [
    input.refusal.reason === "release_in_flight"
      ? "Lervo refused this merge: a CLI release is in flight, and only its own pull request " +
        "merges until its tag exists (ADR-0712)."
      : "Lervo refused this merge: it could not read whether a CLI release is in flight, and a " +
        "merge cannot be undone (ADR-0712).",
    input.refusal.reason === "release_in_flight"
      ? "Merge again after the release is tagged; merging the release pull request names its number."
      : "Try again; check `gh auth status` and the network if it keeps failing.",
    recorded
      ? "Lervo recorded this attempt as `gh_pr_merge_release_held`."
      : "Lervo could not record this attempt as `gh_pr_merge_release_held`.",
  ].join(" ");
}
