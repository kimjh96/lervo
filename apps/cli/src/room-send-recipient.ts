// Who receives work sent to a conversation now (ADR-0698): its lead and the lead's sessions, as
// the launch records and the team say at each offer.
import { listAgents } from "@lervo/agent-workforce";
import {
  defaultRepositoryRegistryPath,
  resolveRegisteredRepository,
} from "@lervo/repository-registry";

import {
  agentSessionRecords,
  hostedLaunchRecordsPath,
  hostedWorkspaceIds,
  latestHostedLaunch,
} from "./hosted-launch-records.js";
import type { TeamAgent } from "./workspace-participants.js";
import { teamAgents } from "./workspace-participants.js";
import { worktreeOfRecord } from "./workspace-worktree.js";

export type SendRecipient =
  | {
      readonly status: "ready";
      readonly agentId: string;
      /** The lead's sessions there, oldest first; a paused one resumes by join. */
      readonly sessions: readonly string[];
      /** The lead's worktree, when it stands. */
      readonly worktree: string | null;
      readonly team: readonly TeamAgent[];
    }
  /** The lead is suspended, or Lervo cannot tell now: the work waits. */
  | { readonly status: "paused" | "unknown" }
  /** The conversation is retired, or no agent leads it: the work goes back. */
  | { readonly status: "gone" };

export type FindRecipient = (workspaceId: string) => Promise<SendRecipient>;

async function found(workspaceId: string, environment: NodeJS.ProcessEnv): Promise<SendRecipient> {
  const path = hostedLaunchRecordsPath(environment);
  const lead = await latestHostedLaunch(path, workspaceId);
  // Records that cannot be read look empty, which says nothing about one conversation.
  if (lead === null)
    return { status: (await hostedWorkspaceIds(path)).size === 0 ? "unknown" : "gone" };
  if (lead.agentId === undefined) return { status: "gone" };
  // A conversation the sweep closed opens again for work; one the owner removed does not.
  if (lead.retiredAt !== undefined) return { status: "gone" };
  const { repositoryRoot } = await resolveRegisteredRepository({
    registryPath: defaultRepositoryRegistryPath(environment),
    projectId: lead.projectId,
  });
  const agents = await listAgents(repositoryRoot, { readOnly: true });
  const agent = agents.find((candidate) => candidate.agentId === lead.agentId);
  if (agent === undefined || agent.status === "retired") return { status: "gone" };
  if (agent.status !== "active") return { status: "paused" };
  const sessions = await agentSessionRecords(path, workspaceId, lead.agentId);
  return {
    status: "ready",
    agentId: lead.agentId,
    sessions: sessions.map((record) => record.sessionId),
    worktree: await worktreeOfRecord(repositoryRoot, lead).catch(() => null),
    team: await teamAgents(repositoryRoot),
  };
}

/** Finds who leads a conversation now. A failed look reads as `unknown`, so the work waits. */
export function findSendRecipient(environment: NodeJS.ProcessEnv = process.env): FindRecipient {
  return (workspaceId) =>
    found(workspaceId, environment).catch(() => ({ status: "unknown" as const }));
}
