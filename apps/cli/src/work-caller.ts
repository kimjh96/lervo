// Who runs `lervo work` (ADR-0700): the agent and the conversation of the provider session the
// command runs in, as its hosted launch record names them. No flag and no text says it.
import { sha256, type WorkAgent } from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";
import {
  hostedLaunchOfSession,
  hostedLaunchRecordsPath,
  latestHostedLaunch,
} from "./hosted-launch-records.js";
import { lookUpCommandSessionAgent } from "./session-agent.js";
import type { TerminalRoots } from "./terminal-roots.js";
import { runGit } from "./workspace-base-git.js";
import { worktreeOfRecord } from "./workspace-worktree.js";

export interface WorkCaller {
  readonly agent: WorkAgent;
  /** The session as the ledger names it, which says what its turn is for. */
  readonly sessionDigest: string;
  /** Whether a conversation is one of this project on this host. */
  knowsConversation(workspaceId: string): Promise<boolean>;
  /** The worktree the agent commits in, wherever the command runs; null when it writes in none. */
  worktree(): Promise<string | null>;
  branchHolds(branch: string, commit: string): Promise<boolean>;
}

function notAnAgent(message: string): never {
  throw new CommandFailure("agent_not_caller", message);
}

export async function callerOfWork(
  environment: NodeJS.ProcessEnv,
  roots: Pick<TerminalRoots, "evidenceRoot">,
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
    knowsConversation: async (workspaceId) => {
      const found = await latestHostedLaunch(path, workspaceId);
      return (
        found !== null &&
        found.room === undefined &&
        found.retiredAt === undefined &&
        found.projectId === launch?.projectId
      );
    },
    worktree: async () =>
      launch === null || launch.access === "read" ? null : worktreeOfRecord(root, launch),
    branchHolds: (branch, commit) =>
      runGit(root, ["merge-base", "--is-ancestor", commit, `refs/heads/${branch}`]).then(
        () => true,
        () => false,
      ),
  };
}
