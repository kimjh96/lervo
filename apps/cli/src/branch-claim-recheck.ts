// Branch claims that went ahead unchecked (Lervo ADE coordination, "Branch claims"): at the
// session's next claim hook or `Stop`, Lervo judges each one as it stands now, reads what a push
// replaced from the remote-tracking branch's reflog, and tells the agent what it found.
import { listWorkspaces } from "@lervo/agent-workforce";
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { boundedRecheck } from "./branch-claim-deferral.js";

import {
  afterwardsNotice,
  droppedAfterwardsFinding,
  heldAfterwardsFinding,
} from "./branch-claim-message.js";
import { resolveBranchTarget, type ClaimedBranch } from "./branch-claim-target.js";
import { baseBranches, type BranchClaimant } from "./branch-claim.js";
import { foreignDroppedCommits, worktreeThatMade } from "./branch-dropped-commits.js";
import { findBranchHolders, liveConversationWorktrees } from "./branch-holders.js";
import type { ClaimHolder } from "./claim-contract.js";
import {
  defaultClaimingConversationPorts,
  findClaimingConversation,
  type ClaimingConversationPorts,
} from "./claim-conversation.js";
import { describeHolder } from "./claim-holder.js";
import { ClaimLog, claimLogPath, type ClaimLogEntry } from "./claim-log.js";
import { runGit } from "./workspace-base-git.js";

/** How long before a deferral a push's reflog entry may be dated, for clock steps and rounding. */
const PUSH_TIME_SLACK_MS = 60_000;
/** The most reflog entries of a remote-tracking branch the check reads. */
const TRACKING_REFLOG_ENTRIES = 50;

/** What a recheck found: the agent's notice, and how many findings it holds. */
export interface BranchRecheck {
  readonly notice: string | null;
  readonly findings: number;
}

const NOTHING: BranchRecheck = { notice: null, findings: 0 };

/** The session's unchecked branch claims, or none when the log is missing or unreadable. */
export function uncheckedBranchClaims(sessionId: string, path = claimLogPath()): ClaimLogEntry[] {
  try {
    const log = ClaimLog.openExisting(path);
    if (log === null) return [];
    try {
      return log.uncheckedBranchesOf(sessionId);
    } finally {
      log.close();
    }
  } catch {
    return [];
  }
}

/**
 * The commit a push replaced and the one it wrote, from the newest `update by push` entry of the
 * remote-tracking branch since `since`; null when no push updated it then. A push that created the
 * branch replaced nothing.
 */
async function pushUpdate(
  claimed: ClaimedBranch & { readonly remote: string },
  since: string,
): Promise<{ readonly before: string | null; readonly after: string } | null> {
  const output = await runGit(claimed.directory, [
    "log",
    "--walk-reflogs",
    "--date=unix",
    "--format=%H%x00%gs%x00%gd",
    `-n${TRACKING_REFLOG_ENTRIES}`,
    `refs/remotes/${claimed.remote}/${claimed.branch}`,
  ]).catch(() => "");
  const entries = output
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [commit = "", subject = "", selector = ""] = line.split("\0");
      const seconds = Number(/@\{(\d+)\}$/u.exec(selector)?.[1] ?? Number.NaN);
      return { commit, subject, at: seconds * 1000 };
    });
  const earliest = Date.parse(since) - PUSH_TIME_SLACK_MS;
  const pushed = entries.findIndex(
    (entry) => entry.subject.startsWith("update by push") && entry.at >= earliest,
  );
  if (pushed === -1) return null;
  return { before: entries[pushed + 1]?.commit ?? null, after: entries[pushed]!.commit };
}

/** The branch an unchecked entry named, resolved now when it was not resolved then. */
async function claimedOf(entry: ClaimLogEntry): Promise<ClaimedBranch | null> {
  const branch = entry.branch!;
  if (branch.name !== null)
    return {
      operation: branch.target.operation,
      remote: branch.remote,
      branch: branch.name,
      sourceCommit: null,
      directory: branch.target.directory,
      operand: branch.target.operand,
    };
  const resolution = await resolveBranchTarget(branch.target);
  return resolution.kind === "branch" ? resolution.claimed : null;
}

/** What Lervo finds now about one unchecked entry, or null when it finds nothing wrong. */
async function findingOf(
  claimant: BranchClaimant,
  entry: ClaimLogEntry,
  bases: ReadonlySet<string>,
): Promise<string | null> {
  const claimed = await claimedOf(entry);
  if (claimed === null || bases.has(claimed.branch)) return null;
  const workspaces = await listWorkspaces(claimant.repositoryRoot);
  const holderOf = async (agentId: string, conversationId: string, worktree: string) =>
    ({
      ...(await describeHolder({
        repositoryRoot: claimant.repositoryRoot,
        agentId,
        workspaceId: conversationId,
        workspaces,
      })),
      kind: "branch",
      worktree,
    }) satisfies ClaimHolder;
  const [held] = await findBranchHolders({
    repositoryRoot: claimant.repositoryRoot,
    claimantConversationId: claimant.conversationId,
    remote: claimed.remote,
    branch: claimed.branch,
    workspaces,
  });
  const findings: string[] = [];
  if (held !== undefined)
    findings.push(
      heldAfterwardsFinding({
        operand: claimed.operand,
        remote: claimed.remote,
        branch: claimed.branch,
        holder: await holderOf(held.agentId, held.conversationId, held.worktree),
        localBranch: held.localBranch,
        claimantAgentId: claimant.agentId,
      }),
    );
  const remote = claimed.remote;
  if (claimed.operation === "push" && remote !== null) {
    const update = await pushUpdate({ ...claimed, remote }, entry.createdAt);
    const commits =
      update?.before === null || update === null
        ? []
        : await foreignDroppedCommits({
            directory: claimed.directory,
            before: update.before,
            after: update.after,
          });
    if (commits.length !== 0) {
      const live = await liveConversationWorktrees(workspaces, claimant.conversationId);
      const madeIn = await worktreeThatMade(commits, [...live.keys()]);
      const maker = madeIn === null ? undefined : live.get(madeIn);
      findings.push(
        droppedAfterwardsFinding({
          operand: claimed.operand,
          remote,
          branch: claimed.branch,
          commits,
          madeBy:
            maker === undefined
              ? null
              : await holderOf(maker.agentId, maker.conversationId!, madeIn!),
          claimantAgentId: claimant.agentId,
        }),
      );
    }
  }
  return findings.length === 0 ? null : findings.join(" ");
}

/**
 * Checks the session's branch claims that went ahead unchecked, as they stand now, and moves each
 * to `resolved` once its finding is in the notice. When `signal` aborts first, nothing is marked:
 * every entry stays unchecked, and the next claim hook or `Stop` checks it again.
 */
export async function recheckUncheckedBranches(input: {
  readonly claimant: BranchClaimant;
  readonly providerSessionId: string;
  readonly signal?: AbortSignal;
  readonly logPath?: string;
}): Promise<BranchRecheck> {
  const entries = uncheckedBranchClaims(input.providerSessionId, input.logPath).filter(
    (entry) => entry.workspaceId === input.claimant.conversationId,
  );
  if (entries.length === 0) return NOTHING;
  const bases = await baseBranches(input.claimant.repositoryRoot);
  const findings: string[] = [];
  for (const entry of entries) {
    const finding = await findingOf(input.claimant, entry, bases);
    if (finding !== null) findings.push(finding);
  }
  if (input.signal?.aborted === true) return NOTHING;
  const log = ClaimLog.openExisting(input.logPath);
  if (log === null) return NOTHING;
  try {
    for (const entry of entries) log.updateState(entry.claimId, "resolved");
  } finally {
    log.close();
  }
  return {
    notice: afterwardsNotice(findings, entries.length - findings.length),
    findings: findings.length,
  };
}

/**
 * The `Stop`'s first run's word on the session's unchecked branch claims: what Lervo found, or
 * null when it found nothing wrong, had nothing to check, or could not finish before `deadline`,
 * on the `performance.now()` clock. A clean check resolves its entries without blocking the turn.
 */
export async function branchFindingsAtStop(input: {
  readonly provider: TerminalIntegrationProvider;
  readonly providerSessionId: string;
  readonly workingDirectory: string;
  readonly deadline: number;
  readonly ports?: ClaimingConversationPorts;
}): Promise<string | null> {
  if (uncheckedBranchClaims(input.providerSessionId).length === 0) return null;
  try {
    const conversation = await findClaimingConversation(
      input,
      input.ports ?? defaultClaimingConversationPorts,
    );
    if (conversation === null) return null;
    let findings = 0;
    const notice = await boundedRecheck(async (signal) => {
      const rechecked = await recheckUncheckedBranches({
        claimant: {
          repositoryRoot: conversation.repositoryRoot,
          conversationId: conversation.workspaceId,
          agentId: conversation.agentId,
        },
        providerSessionId: input.providerSessionId,
        signal,
      });
      findings = rechecked.findings;
      return rechecked.notice;
    }, input.deadline);
    return findings === 0 ? null : notice;
  } catch {
    return null;
  }
}
