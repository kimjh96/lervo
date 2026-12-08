// ADR-0712, decision 5, and ADR-0725, decision 3: an agent's merge that must wait for a release.
// The provider's pre-tool hook refuses a merge into the checkout's repository while a merged
// release has no tag, while a release pull request is behind the base, and while another release
// pull request is brought up to date in its merge window (`checkout-merge-hold.ts` reads them). It
// keeps a private record of each refusal in the repository's Lervo state, which the attention
// report shows for a day as `gh_pr_merge_release_held`. A repository without the release
// workflows holds no merge.
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { partyName, sha256, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { readCheckoutMergeRefusal, type MergeRefusal } from "./checkout-merge-hold.js";
import { readMergeReviewRefusal } from "./checkout-merge-review.js";
import { lookUpSessionAgent } from "./session-agent.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { holdingText } from "./work-holding-text.js";

const execute = promisify(execFile);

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

export type GhPrMergeReleaseHeldReason =
  | "release_in_flight"
  | "release_unreadable"
  | "release_pr_behind"
  | "release_merge_window"
  // ADR-0777: a review of the work the pull request carries does not approve its head.
  | "review_unapproved"
  | "review_unreadable";
const REASONS: readonly string[] = [
  "release_in_flight",
  "release_unreadable",
  "release_pr_behind",
  "release_merge_window",
  "review_unapproved",
  "review_unreadable",
];
/** The reasons whose check could not read what it needed. */
export const UNREADABLE_REASONS: readonly GhPrMergeReleaseHeldReason[] = [
  "release_unreadable",
  "review_unreadable",
];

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

/** `owner/name` of a GitHub repository written as `owner/name`, `host/owner/name`, or a URL. */
export function repositorySlug(written: string): string | null {
  const parts = written
    .trim()
    .replace(/\.git$/u, "")
    .split(/[/:]/u)
    .filter((part) => part !== "");
  return parts.length < 2 ? null : parts.slice(-2).join("/").toLowerCase();
}

/** The checkout's `origin` as `owner/name`, or null when it cannot be read. */
async function originSlug(directory: string): Promise<string | null> {
  try {
    const { stdout } = await execute("git", ["remote", "get-url", REMOTE], {
      cwd: directory,
      timeout: 1000,
    });
    return repositorySlug(stdout);
  } catch {
    return null;
  }
}

/**
 * The `gh pr merge` calls of a tool call that merge in this checkout's repository. A `--repo` that
 * names another `owner/name` than `origin` leaves; one naming the same repository, or one that
 * cannot be compared, stays, so writing the checkout's own repository does not pass the hold.
 */
export async function checkoutMerges(
  calls: readonly TerminalKnowledgeCall[],
  directory: string,
): Promise<MergeCall[]> {
  const merges = calls.filter(
    (call): call is MergeCall => call.kind === "action" && call.action === "merge",
  );
  if (!merges.some((merge) => merge.repository !== undefined)) return merges;
  const origin = await originSlug(directory);
  return merges.filter((merge) => {
    if (merge.repository === undefined || origin === null) return true;
    const named = repositorySlug(merge.repository);
    return named === null || named === origin;
  });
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
    typeof entry.reason !== "string" ||
    !REASONS.includes(entry.reason)
  )
    return null;
  return {
    at: entry.at,
    provider: entry.provider,
    sessionDigest: entry.sessionDigest,
    agentId: entry.agentId,
    pullRequest: entry.pullRequest as number | null,
    reason: entry.reason as GhPrMergeReleaseHeldReason,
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
 * The refusal for a tool call whose merges into the checkout's repository must wait for a review of
 * their head (ADR-0777) or for a release, recorded, or null when they may run. Only a call that
 * merges reads the signals. The review is read first: it changes nothing, while a release refusal
 * may open a merge window that holds other agents' merges.
 */
export async function refuseHeldMerge(input: {
  calls: readonly TerminalKnowledgeCall[];
  workingDirectory: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  environment: NodeJS.ProcessEnv;
  now: Date;
}): Promise<string | null> {
  const merges = await checkoutMerges(input.calls, input.workingDirectory);
  if (merges.length === 0) return null;
  const review = await readMergeReviewRefusal(input.workingDirectory, merges);
  if (review !== null) return refuseGhPrMergeReleaseHeld({ ...input, refusal: review });
  const agentId = await sessionAgentId(input.provider, input.providerSessionId, input.environment);
  const refusal = await readCheckoutMergeRefusal(
    input.workingDirectory,
    merges,
    { providerSessionId: input.providerSessionId, agentId },
    input.now,
  );
  return refusal === null ? null : refuseGhPrMergeReleaseHeld({ ...input, refusal, agentId });
}

/** The session's agent for a merge window record, or null when none reads within a second. */
async function sessionAgentId(
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
  environment: NodeJS.ProcessEnv,
): Promise<string | null> {
  return withinTerminalDeadline(performance.now() + RECORD_BUDGET_MS, "session_agent", async () => {
    const lookup = await lookUpSessionAgent(provider, providerSessionId, environment);
    return lookup.status === "agent" ? lookup.agent.agentId : null;
  }).catch(() => null);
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
  refusal: MergeRefusal;
  /** The session's agent when the caller already looked it up; otherwise it is looked up here. */
  agentId?: string | null;
}): Promise<string> {
  const recorded = await withinTerminalDeadline(
    performance.now() + RECORD_BUDGET_MS,
    "merge_refusal_record",
    async () => {
      const { evidenceRoot } = await resolveTerminalRoots(input.workingDirectory);
      // Read without counting a miss: a refusal delivers no memory, so it loses none.
      const agentId =
        input.agentId !== undefined
          ? input.agentId
          : await lookUpSessionAgent(input.provider, input.providerSessionId, input.environment)
              .then((lookup) => (lookup.status === "agent" ? lookup.agent.agentId : null))
              .catch(() => null);
      await recordGhPrMergeReleaseHeld(evidenceRoot, {
        at: input.now.toISOString(),
        provider: input.provider,
        sessionDigest: sha256(input.providerSessionId),
        agentId,
        pullRequest: input.refusal.pullRequest,
        reason: input.refusal.reason,
      });
      return true;
    },
  ).catch(() => false);
  return [
    ...refusalText(input.refusal),
    recorded
      ? "Lervo recorded this attempt as `gh_pr_merge_release_held`."
      : "Lervo could not record this attempt as `gh_pr_merge_release_held`.",
  ].join(" ");
}

const named = (pullRequest: number | null, kind = "release ") =>
  pullRequest === null ? `the ${kind}pull request` : `${kind}pull request #${pullRequest}`;

/**
 * The carried work whose reviews hold a merge's head, each with its reviewers' last words in the
 * words `lervo work done` uses for a result, where "this commit" is the head.
 */
function heldText(refusal: MergeRefusal): string {
  return (refusal.review?.held ?? [])
    .map(({ itemId, holding }) => `work ${itemId}: ${holdingText(holding, partyName).join("; ")}`)
    .join(". ");
}

/** Why the merge waits and what makes it run, for each reason. */
function refusalText(refusal: MergeRefusal): string[] {
  const until = refusal.window === undefined ? null : refusal.window.expiresAt;
  switch (refusal.reason) {
    case "review_unapproved":
      return [
        `Lervo refused this merge: the reviews of the work ${named(refusal.pullRequest, "")} ` +
          `carries do not approve its head ${refusal.review?.head ?? "(unknown)"} (ADR-0777): ` +
          `${heldText(refusal)}.`,
        "An approval of an earlier commit, including one before a merge of the base, does not " +
          "approve the head. Ask each named review's reviewer to approve this exact head with " +
          "`lervo work done --commit <head>`, then merge with `--match-head-commit <head>`.",
      ];
    case "review_unreadable":
      return [
        "Lervo refused this merge: it could not read whether the reviews of the work the pull " +
          "request carries approve its head, and a merge cannot be undone (ADR-0777).",
        "Try again; check the network, the `origin` remote, the repository's Lervo store, and " +
          "the pull request's number or branch if it keeps failing. A merge whose pull request " +
          "the command does not name, such as a GraphQL one, cannot be read; name it with " +
          "`gh pr merge <number>`.",
      ];
    case "release_in_flight":
      return [
        "Lervo refused this merge: a CLI release merged into the base and has no tag yet, and " +
          "nothing merges until it does (ADR-0712).",
        "Merge again once the release tag exists; release preparation creates it on its next run.",
      ];
    case "release_unreadable":
      return [
        "Lervo refused this merge: Git could not tell whether a release holds it, and a merge " +
          "cannot be undone (ADR-0712, ADR-0725).",
        "Try again; check the network, the `origin` remote, and the pull request's number or " +
          "branch if it keeps failing. A merge whose pull request the command does not name, such " +
          "as a GraphQL one, cannot be read; name it with `gh pr merge <number>`. A release merge " +
          "window record that does not read, `lervo/release-merge-window.json` under the clone's " +
          "common Git directory, refuses too until it is removed.",
      ];
    case "release_pr_behind":
      return [
        `Lervo refused this merge: ${named(refusal.pullRequest)} carries a release, and its head ` +
          "does not contain the base, so the merge would not be the tree its checks verified " +
          "(ADR-0725).",
        "A CLI release merges behind the base once its tag names its head: after the head's " +
          "dispatched checks pass and its review approves that head, run `gh workflow run " +
          "release-preparation.yml --ref main -f pull_request=<number> -f head=<sha>`, wait for " +
          "the tag, and merge again (ADR-0767). Otherwise, bring " +
          "it up to date, then merge again once the new head's checks pass. For " +
          "`lervo/release-cli`, run `gh workflow run release-preparation.yml` once the base " +
          "head's Code quality check passed. For a feature pull request whose tip is the CLI " +
          "preparation, run `gh workflow run release-pull-request.yml -f pull_request=<number>`; " +
          "when the tip is the ADE preparation of `lervo-release[bot]`, run " +
          "`gh workflow run ade-release-pull-request.yml -f pull_request=<number>` (ADR-0749). " +
          "Otherwise, such as for a preparation committed by hand, run " +
          "`gh pr update-branch <number>`.",
        refusal.windowRecorded === true
          ? `Other agents' merges wait for it until ${until}.`
          : refusal.windowCapped === true
            ? "This release already held other merges for three hours, so they are not held again."
            : "Lervo could not record the release merge window, so other merges are not held.",
      ];
    case "release_merge_window":
      return [
        `Lervo refused this merge: ${named(refusal.window?.pullRequest ?? null)} ` +
          "is being brought up to date to merge, and other merges wait for it (ADR-0725).",
        `Merge again once it has merged, or after ${until}.`,
      ];
  }
}
