// Who runs `lervo work` (ADR-0700): the agent and the conversation of the provider session the
// command runs in, as its hosted launch record names them. No flag and no text says it.
import { sha256, type WorkAgent } from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";
import {
  hostedLaunchOfSession,
  hostedLaunchRecordsPath,
  latestHostedLaunch,
} from "./hosted-launch-records.js";
import { roomSessionRecords } from "./hosted-launch-conversations.js";
import { executingSession } from "./executing-session.js";
import { lookUpCommandSessionAgent } from "./session-agent.js";
import type { TerminalRoots } from "./terminal-roots.js";
import { runGit } from "./workspace-base-git.js";
import { worktreeOfRecord } from "./workspace-worktree.js";

export interface WorkCaller {
  readonly agent: WorkAgent;
  /** The session as the ledger names it, which says what its turn is for. */
  readonly sessionDigest: string;
  /** The provider session itself, to read what it was delivered (ADR-0726). */
  readonly session: { readonly provider: "claude" | "codex"; readonly providerSessionId: string };
  /** Whether a conversation is one of this project on this host. */
  knowsConversation(workspaceId: string): Promise<boolean>;
  /**
   * The session of the process the command really runs under, by its digest, or null when none is
   * found. It is only recorded: an environment can name another session, and the record then shows
   * which one did.
   */
  executedBy(): Promise<string | null>;
  /** The worktree an agent commits in, wherever it runs commands; null when it writes in none. */
  worktreeOf(party: WorkAgent): Promise<string | null>;
  branchHolds(branch: string, commit: string): Promise<BranchHolding>;
}

/**
 * Whether a branch holds a commit. When it does not, `remoteCopy` names the remote branch whose
 * local copy was read: that copy is as old as the last fetch, so a merge made since (with `gh`, say)
 * is missing from it until it is fetched again.
 */
export type BranchHolding =
  { held: true } | { held: false; remoteCopy: { remote: string; branch: string } | null };

function notAnAgent(message: string): never {
  throw new CommandFailure("agent_not_caller", message);
}

export async function callerOfWork(
  environment: NodeJS.ProcessEnv,
  roots: Pick<TerminalRoots, "evidenceRoot">,
  processId: number = process.pid,
): Promise<WorkCaller> {
  const lookup = await lookUpCommandSessionAgent(environment);
  if (lookup.status === "unreadable")
    throw new CommandFailure(
      "launch_records_unreadable",
      "Lervo could not read its launch records, so it cannot tell which agent this session is; nothing was changed.",
    );
  if (lookup.status === "none" || lookup.agent.conversationId === null)
    return notAnAgent("Only an agent in a conversation has work; Lervo started none here.");
  const { agent, session } = lookup;
  if (environment.LERVO_AGENT_ID !== agent.agentId)
    notAnAgent(`This session is ${agent.agentId}; LERVO_AGENT_ID names another agent.`);
  const path = hostedLaunchRecordsPath(environment);
  const launch = await hostedLaunchOfSession(path, session.provider, session.providerSessionId);
  const root = roots.evidenceRoot;
  return {
    agent: {
      kind: "agent",
      agentId: agent.agentId,
      workspaceId: agent.conversationId as string,
    },
    sessionDigest: sha256(`${session.provider}\0${session.providerSessionId}`),
    session: { provider: session.provider, providerSessionId: session.providerSessionId },
    knowsConversation: async (workspaceId) => {
      const found = await latestHostedLaunch(path, workspaceId);
      return (
        found !== null &&
        found.room === undefined &&
        found.retiredAt === undefined &&
        found.projectId === launch?.projectId
      );
    },
    executedBy: async () => {
      const found = await executingSession(path, processId).catch(() => null);
      return found === null ? null : sha256(`${found.provider}\0${found.sessionId}`);
    },
    worktreeOf: async (party) => {
      const sessions = await roomSessionRecords(path, party.workspaceId);
      const own = sessions.find(({ agentId }) => agentId === party.agentId);
      return own === undefined || own.access === "read" ? null : worktreeOfRecord(root, own);
    },
    branchHolds: (branch, commit) => branchHolds(root, branch, commit),
  };
}

/**
 * The refs a branch name can mean: the local branch, the remote's copy (`main` also means
 * `origin/main`), or a remote branch named in full. A checkout's local `main` can lag behind or
 * carry Lervo's own unpublished commits (ADR-0704), so a merge already on the remote counts.
 */
export function branchRefs(branch: string): string[] {
  if (branch.startsWith("refs/")) return [branch];
  return [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`, `refs/remotes/${branch}`];
}

/** Whether any ref `branch` can mean holds `commit`, else the remote copy it read, if any. */
async function branchHolds(root: string, branch: string, commit: string): Promise<BranchHolding> {
  let remoteCopy: { remote: string; branch: string } | null = null;
  for (const ref of branchRefs(branch)) {
    const held = await runGit(root, ["merge-base", "--is-ancestor", commit, ref]).then(
      () => true,
      () => false,
    );
    if (held) return { held: true };
    const remote = /^refs\/remotes\/([^/]+)\/(.+)$/.exec(ref);
    if (remoteCopy === null && remote !== null && (await refExists(root, ref)))
      remoteCopy = { remote: remote[1]!, branch: remote[2]! };
  }
  return { held: false, remoteCopy };
}

async function refExists(root: string, ref: string): Promise<boolean> {
  return runGit(root, ["show-ref", "--verify", "--quiet", ref]).then(
    () => true,
    () => false,
  );
}
