// Branch claims that went ahead unchecked (Lervo ADE coordination, "Branch claims"): at the
// session's next claim hook or `Stop`, Lervo judges the branch each one recorded before its call
// ran: who holds it now, and which commits the branch lost since that call that the worktree never
// had. It tells the agent what it found, and keeps an entry it could not check.
import { listWorkspaces } from "@lervo/agent-workforce";
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { boundedRecheck } from "./branch-claim-deferral.js";
import {
  afterwardsNotice,
  droppedAfterwardsFinding,
  heldAfterwardsFinding,
} from "./branch-claim-message.js";
import { trackingTip } from "./branch-claim-snapshot.js";
import { baseBranches, type BranchClaimant } from "./branch-claim.js";
import { foreignDroppedCommits, worktreeThatMade } from "./branch-dropped-commits.js";
import { findBranchHolders, liveConversationWorktrees } from "./branch-holders.js";
import type { ClaimBranch, ClaimHolder } from "./claim-contract.js";
import {
  defaultClaimingConversationPorts,
  findClaimingConversation,
  type ClaimingConversationPorts,
} from "./claim-conversation.js";
import { describeHolder } from "./claim-holder.js";
import { deferralCode } from "./claim-deferral.js";
import { ClaimLog, claimLogPath, type ClaimLogEntry } from "./claim-log.js";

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
 * One entry's check: what Lervo found, null for nothing wrong, or why it could not check yet. An
 * entry it could not check stays `deferred`, and the next claim hook or `Stop` checks it again.
 */
type Judged =
  | { readonly kind: "checked"; readonly finding: string | null }
  | { readonly kind: "kept"; readonly reason: string };

/** The holder finding for the branch the entry recorded, or null when no other conversation holds it. */
async function heldFinding(
  claimant: BranchClaimant,
  branch: ClaimBranch & { readonly name: string },
  holderOf: (agentId: string, conversationId: string, worktree: string) => Promise<ClaimHolder>,
  workspaces: Awaited<ReturnType<typeof listWorkspaces>>,
): Promise<string | null> {
  const [held] = await findBranchHolders({
    repositoryRoot: claimant.repositoryRoot,
    claimantConversationId: claimant.conversationId,
    remote: branch.remote,
    branch: branch.name,
    workspaces,
  });
  if (held === undefined) return null;
  return heldAfterwardsFinding({
    operand: branch.target.operand,
    remote: branch.remote,
    branch: branch.name,
    holder: await holderOf(held.agentId, held.conversationId, held.worktree),
    localBranch: held.localBranch,
    claimantAgentId: claimant.agentId,
  });
}

/**
 * The commits the remote-tracking branch held before the call and holds no longer, that this
 * worktree never had: compared from the tip recorded before the call to the tip now, so no reflog
 * entry has to be picked and another worktree's push is never taken for this one.
 */
async function lostFinding(
  claimant: BranchClaimant,
  branch: ClaimBranch & { readonly name: string; readonly remote: string },
  holderOf: (agentId: string, conversationId: string, worktree: string) => Promise<ClaimHolder>,
  workspaces: Awaited<ReturnType<typeof listWorkspaces>>,
): Promise<string | null> {
  const before = branch.trackingBefore ?? null;
  const directory = branch.target.directory;
  if (before === null) return null;
  const now = await trackingTip(directory, branch.remote, branch.name);
  if (now === before) return null;
  const commits = await foreignDroppedCommits({ directory, before, after: now });
  if (commits.length === 0) return null;
  const live = await liveConversationWorktrees(workspaces, claimant.conversationId);
  const madeIn = await worktreeThatMade(commits, [...live.keys()]);
  const maker = madeIn === null ? undefined : live.get(madeIn);
  return droppedAfterwardsFinding({
    operand: branch.target.operand,
    remote: branch.remote,
    branch: branch.name,
    commits,
    madeBy:
      maker === undefined ? null : await holderOf(maker.agentId, maker.conversationId!, madeIn!),
    claimantAgentId: claimant.agentId,
  });
}

/**
 * Checks one entry against the branch it recorded before its call ran, never against the
 * worktree's branch now. Any failure keeps the entry unchecked with its cause.
 */
async function judge(
  claimant: BranchClaimant,
  entry: ClaimLogEntry,
  bases: ReadonlySet<string>,
): Promise<Judged> {
  const branch = entry.branch!;
  const name = branch.name;
  if (name === null) return { kind: "kept", reason: "branch_unrecorded" };
  if (bases.has(name)) return { kind: "checked", finding: null };
  try {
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
    const recorded = { ...branch, name };
    const remote = branch.remote;
    const findings = [
      await heldFinding(claimant, recorded, holderOf, workspaces),
      branch.target.operation === "push" && remote !== null
        ? await lostFinding(claimant, { ...recorded, remote }, holderOf, workspaces)
        : null,
    ].filter((finding) => finding !== null);
    return { kind: "checked", finding: findings.length === 0 ? null : findings.join(" ") };
  } catch (error) {
    return { kind: "kept", reason: deferralCode(error) };
  }
}

/**
 * Checks the session's branch claims that went ahead unchecked against what each recorded before
 * its call ran, and moves each one it could check to `resolved` once its finding is in the notice.
 * One it could not check stays `deferred`, and the notice says why. When `signal` aborts first,
 * nothing is marked, and the next claim hook or `Stop` checks every entry again.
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
  const judged: { readonly entry: ClaimLogEntry; readonly result: Judged }[] = [];
  for (const entry of entries)
    judged.push({ entry, result: await judge(input.claimant, entry, bases) });
  if (input.signal?.aborted === true) return NOTHING;
  const log = ClaimLog.openExisting(input.logPath);
  if (log === null) return NOTHING;
  try {
    for (const { entry, result } of judged)
      if (result.kind === "checked") log.updateState(entry.claimId, "resolved");
      else log.touch(entry.claimId);
  } finally {
    log.close();
  }
  const findings = judged.flatMap(({ result }) =>
    result.kind === "checked" && result.finding !== null ? [result.finding] : [],
  );
  // An entry Lervo could not check is named once, at its first try; later tries stay quiet, and
  // the entry stays deferred where the conversation's line shows it.
  const kept = judged.filter(({ result }) => result.kind === "kept");
  const firstTries = kept.flatMap(({ entry, result }) =>
    result.kind === "kept" && entry.updatedAt === entry.createdAt
      ? [{ operand: entry.branch!.target.operand, reason: result.reason }]
      : [],
  );
  const notice = afterwardsNotice({
    findings,
    clean: judged.length - findings.length - kept.length,
    kept: firstTries,
  });
  return { notice: notice === "" ? null : notice, findings: findings.length };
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
