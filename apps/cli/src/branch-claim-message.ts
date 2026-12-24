// What a branch claim tells the agent (Lervo ADE coordination, "Branch claims"): a refusal names
// the branch, the conversation that holds it with its title and ID, its agent and that agent's
// session, then what to do next. A notice says that a check did not finish, or what Lervo found when it checked afterwards.
import { type HostedBranchTarget, MAX_CLAIM_REASON_CHARACTERS } from "@lervo/adapter-contract";

import type { ClaimHolder } from "./claim-contract.js";
import { holderLabel } from "./claim-message.js";

/** The most commits a message names before it counts the rest. */
const NAMED_COMMITS = 3;

export const BRANCH_CONFLICT_REASON =
  "Two conversations writing one branch overwrite each other's commits.";

/** A branch as a message names it, with its remote when Lervo knows it. */
export function branchLabel(remote: string | null, branch: string): string {
  return remote === null ? `\`${branch}\`` : `\`${branch}\` on \`${remote}\``;
}

/** Up to three short commit IDs in backquotes, and how many more. */
export function listedCommits(commits: readonly string[]): string {
  const named = commits.slice(0, NAMED_COMMITS).map((commit) => `\`${commit.slice(0, 9)}\``);
  const more = commits.length - named.length;
  return more > 0 ? `${named.join(", ")} and ${more} more` : named.join(", ");
}

function bounded(message: string): string {
  return message.length <= MAX_CLAIM_REASON_CHARACTERS
    ? message
    : `${message.slice(0, MAX_CLAIM_REASON_CHARACTERS - 1)}…`;
}

/** The holder's conversation, with its title when Lervo knows it, and its ID. */
export function conversationLabel(holder: ClaimHolder): string {
  const id = `\`${holder.workspaceId ?? "unknown"}\``;
  return holder.conversationTitle === null
    ? `another conversation (${id})`
    : `the conversation "${holder.conversationTitle}" (${id})`;
}

/**
 * What the agent does next about a holder: mention it with the change, or wait until its
 * conversation is retired. The claimant's own agent leading that conversation is the same agent
 * in another session, which a mention does not reach, so the change belongs there instead.
 */
export function branchChoices(holder: ClaimHolder, claimantAgentId: string): string {
  const retired = "wait until that conversation is retired";
  if (holder.agentId === claimantAgentId)
    return `That conversation is yours, in another session. Say in your answer that the change belongs there, so it is made in that conversation, or ${retired}.`;
  if (holder.origin === "team")
    return `Mention @${holder.displayName} in the room with the change you need, or ${retired}.`;
  return `Continue with other work, or ${retired}.`;
}

/** How a holder holds the branch: the branch itself, or a local branch that tracks it. */
function heldAs(branch: string, localBranch: string): string {
  return localBranch === branch
    ? `has it checked out`
    : `has \`${localBranch}\` checked out, which tracks it,`;
}

/**
 * How a branch held only by trackers gets one owner: Git lets one worktree check it out under its
 * own name, and that worktree owns it ahead of trackers. Empty when the holder has it so.
 */
function trackerOwnership(branch: string, localBranch: string): string {
  return localBranch === branch
    ? ""
    : `No conversation has \`${branch}\` checked out under its own name, so every one that ` +
        `tracks it holds it; the one that checks it out under that name owns it. `;
}

/** The refusal of a push or a detach onto a branch another conversation holds. */
export function branchHeldMessage(input: {
  readonly operation: "push" | "detach";
  readonly remote: string | null;
  readonly branch: string;
  readonly holder: ClaimHolder;
  readonly localBranch: string;
  readonly claimantAgentId: string;
}): string {
  const { holder } = input;
  const what = input.operation === "push" ? "push" : "switch";
  const again = input.operation === "push" ? "push to it" : "start work on it";
  return bounded(
    `Lervo stopped this ${what}. Branch ${branchLabel(input.remote, input.branch)} belongs to ` +
      `${conversationLabel(holder)}, where ${sessionHolderLabel(holder)} ` +
      `${heldAs(input.branch, input.localBranch)} in \`${holder.worktree ?? "its worktree"}\`. ` +
      `${BRANCH_CONFLICT_REASON} ${trackerOwnership(input.branch, input.localBranch)}` +
      `Do not ${again} another way. ` +
      branchChoices(holder, input.claimantAgentId),
  );
}

/**
 * The holder's agent, with the Lervo session label of its session when Lervo knows it, so two
 * sessions of one agent are told apart.
 */
function sessionHolderLabel(holder: ClaimHolder): string {
  const session = holder.session ?? null;
  return session === null
    ? holderLabel(holder)
    : `${holderLabel(holder)} in session \`${session}\``;
}

/** Where dropped commits were made: the conversation and its agent, when Lervo found them. */
function madeSentence(commits: readonly string[], madeBy: ClaimHolder | null): string {
  const they = commits.length === 1 ? "It was" : "They were";
  return madeBy === null
    ? `${they} made outside this worktree.`
    : `${they} made in ${conversationLabel(madeBy)} by ${sessionHolderLabel(madeBy)}.`;
}

/** Who to ask when the dropped commits should not stay: their maker, never by dropping them. */
function droppedChoices(
  commits: readonly string[],
  madeBy: ClaimHolder | null,
  claimantAgentId: string,
): string {
  if (madeBy === null) return "";
  const [they, them] = commits.length === 1 ? ["it does", "it"] : ["they do", "them"];
  const instead = `If ${they} not belong on the branch,`;
  if (madeBy.agentId === claimantAgentId)
    return ` ${instead} say so in your answer instead of dropping ${them}.`;
  return madeBy.origin === "team"
    ? ` ${instead} mention @${madeBy.displayName} in the room instead of dropping ${them}.`
    : "";
}

/** The refusal of a push that would drop commits this worktree never had. */
export function droppedCommitsMessage(input: {
  readonly remote: string;
  readonly branch: string;
  readonly commits: readonly string[];
  /** The conversation whose worktree made a dropped commit, when Lervo found one. */
  readonly madeBy: ClaimHolder | null;
  readonly claimantAgentId: string;
}): string {
  const count = input.commits.length;
  const them = count === 1 ? "it" : "them";
  return bounded(
    `Lervo stopped this push. It would drop ${count === 1 ? "a commit" : `${count} commits`} on ` +
      `\`${input.remote}/${input.branch}\` that this worktree never had: ` +
      `${listedCommits(input.commits)}. ${madeSentence(input.commits, input.madeBy)} Bring ` +
      `${them} in first, with \`git pull --rebase\` or a merge of ` +
      `\`${input.remote}/${input.branch}\`, then push again. Do not force the push another way.` +
      droppedChoices(input.commits, input.madeBy, input.claimantAgentId),
  );
}

/** The refusal of a push or a detach whose branch Lervo cannot read from the command. */
export function unresolvedBranchMessage(
  operation: HostedBranchTarget["operation"],
  operand: string,
): string {
  if (operation === "detach")
    return bounded(
      `Lervo stopped this command because it cannot tell which branch \`${operand}\` names ` +
        `without running it: the shell expands it. Nothing was checked out. Run it again with the ` +
        `start point written out, such as \`git switch --detach origin/<branch>\` or a commit, so ` +
        `Lervo can check that no other conversation holds it.`,
    );
  return bounded(
    `Lervo stopped this command because it cannot tell which branch \`${operand}\` writes ` +
      `without running it: a shell expansion, a directory it cannot read, a pattern, or every ` +
      `branch at once. Nothing was pushed. Run it again with each branch written out, such as ` +
      `\`git push origin HEAD:<branch>\`, and any other directory as \`git -C /path push\`, so ` +
      `Lervo can check that no other conversation holds it.`,
  );
}

/** The notice of a branch claim Lervo could not decide in time: the call goes ahead unchecked. */
export function deferredBranchNotice(cause: string, operands: readonly string[]): string {
  const named = operands.map((operand) => `\`${operand}\``).join(", ");
  return bounded(
    `Lervo could not check in time (${cause}) whether another conversation holds the branch ` +
      `that ${named} writes. The command goes ahead unchecked. Lervo checks it at your next tool ` +
      `call or when this turn ends, and tells you what it finds.`,
  );
}

/** What Lervo found afterwards about a push or a switch that went ahead unchecked. */
export function heldAfterwardsFinding(input: {
  readonly operand: string;
  readonly remote: string | null;
  readonly branch: string;
  readonly holder: ClaimHolder;
  readonly localBranch: string;
  readonly claimantAgentId: string;
}): string {
  const { holder } = input;
  return (
    `\`${input.operand}\` wrote branch ${branchLabel(input.remote, input.branch)}, which belongs ` +
    `to ${conversationLabel(holder)}, where ${holderLabel(holder)} ` +
    `${heldAs(input.branch, input.localBranch)} in \`${holder.worktree ?? "its worktree"}\`. ` +
    `${BRANCH_CONFLICT_REASON} Do not push to it again. ${branchChoices(holder, input.claimantAgentId)} ` +
    `Say what you pushed, so that conversation brings it in before its next push.`
  );
}

/** What Lervo found afterwards about a push that dropped commits its worktree never had. */
export function droppedAfterwardsFinding(input: {
  readonly operand: string;
  readonly remote: string;
  readonly branch: string;
  readonly commits: readonly string[];
  readonly madeBy: ClaimHolder | null;
  readonly claimantAgentId: string;
}): string {
  const them = input.commits.length === 1 ? "it" : "them";
  return (
    `\`${input.operand}\` dropped ${listedCommits(input.commits)} from ` +
    `\`${input.remote}/${input.branch}\`, which this worktree never had. ` +
    `${madeSentence(input.commits, input.madeBy)} Bring ` +
    `${them} back: merge or cherry-pick ${them}, then push without force. Tell the owner if you ` +
    `cannot.${droppedChoices(input.commits, input.madeBy, input.claimantAgentId)}`
  );
}

/**
 * The after-the-fact notice of the calls Lervo checked once it could: what it found, or that it
 * found nothing, so the agent knows the earlier unchecked call is now checked, and which calls it
 * could not check yet, with the cause. Empty when there is nothing to say.
 */
export function afterwardsNotice(input: {
  readonly findings: readonly string[];
  readonly clean: number;
  readonly kept: readonly { readonly operand: string; readonly reason: string }[];
}): string {
  const { findings, clean, kept } = input;
  const parts: string[] = [];
  if (findings.length !== 0)
    parts.push(`Lervo has now checked what went ahead unchecked. ${findings.join(" ")}`);
  else if (clean !== 0)
    parts.push(
      `Lervo has now checked ${clean === 1 ? "the branch command" : `${clean} branch commands`} ` +
        `that went ahead unchecked: no other conversation holds the branch, and no push dropped ` +
        `a commit this worktree never had.`,
    );
  if (kept.length !== 0)
    parts.push(
      `Lervo could not check ${kept.map(({ operand, reason }) => `\`${operand}\` (${reason})`).join(", ")} ` +
        `yet. It checks again at your next tool call or when this turn ends.`,
    );
  return parts.length === 0 ? "" : bounded(parts.join(" "));
}
