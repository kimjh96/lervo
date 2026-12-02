import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import {
  requestKnowledgeResidentCycle,
  enqueueInstructionCapture,
  listQueuedInstructionCaptures,
  readPrecedingAgentTurn,
  recordPrecedingAgentTurn,
} from "@lervo/repository-knowledge-runtime";

import { hostedLaunchOfSession, hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { lookUpSessionAgent } from "./session-agent.js";
import type { TerminalWorkspaceBinding } from "./terminal-workspace-lifecycle.js";

/**
 * Whether the session's turns come from the app. What the owner writes there the core keeps by its
 * number (`keepOwnerWords`); every other text in it is an agent's or Lervo's. A session whose launch
 * record cannot be read may be one of those, so nothing in it counts as the owner's.
 */
async function saidInApp(
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
): Promise<boolean> {
  const agent = await lookUpSessionAgent(provider, providerSessionId).catch(() => null);
  if (agent === null || agent.status === "unreadable") return true;
  const launch = await hostedLaunchOfSession(
    hostedLaunchRecordsPath(),
    provider,
    providerSessionId,
  );
  return launch?.conversationMode === "native";
}

/**
 * The hook-side half of ADR-0467 owner-turn capture. It only queues the owner's prompt, with the
 * agent reply that preceded it, for the knowledge resident; it never calls a provider, never
 * classifies text, and never writes an event. Sessions bound to an assignment workspace are
 * excluded because their prompts come from Lervo or another agent, not from the owner.
 */
export async function queueTerminalOwnerTurn(input: {
  root: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  prompt: string;
  workspaceBinding: TerminalWorkspaceBinding | null;
  now: Date;
}): Promise<boolean> {
  if (input.workspaceBinding !== null) return false;
  if (await saidInApp(input.provider, input.providerSessionId)) return false;
  const precedingAgentTurn = await readPrecedingAgentTurn({
    repositoryRoot: input.root,
    provider: input.provider,
    providerSessionId: input.providerSessionId,
    now: input.now,
  });
  // ADR-0693: a turn typed into an agent's own session is addressed to that agent, whose reply
  // preceded it; a correction of its own work can then become its memory rather than a rule.
  const agent = await lookUpSessionAgent(input.provider, input.providerSessionId).catch(() => null);
  const result = await enqueueInstructionCapture({
    repositoryRoot: input.root,
    source: "terminal_prompt",
    provider: input.provider,
    ownerTurn: input.prompt,
    precedingAgentTurn,
    addressedAgentId: agent?.status === "agent" ? agent.agent.agentId : null,
    now: input.now,
  });
  // ADR-0606: the queue appends no event, so the resident is asked to look at it.
  if (result.status === "queued") await requestKnowledgeResidentCycle(input.root);
  return result.status === "queued" || result.status === "already_queued";
}

/**
 * Keeps the agent's final reply of this turn as context for the owner's next prompt, and reports
 * whether queued owner turns are waiting so `Stop` can start a detached resident cycle.
 */
export async function settleTerminalAgentTurn(input: {
  root: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  lastAssistantMessage: string | null | undefined;
  workspaceBinding: TerminalWorkspaceBinding | null;
  now: Date;
}): Promise<{ capturePending: boolean }> {
  if (input.workspaceBinding !== null) return { capturePending: false };
  await recordPrecedingAgentTurn({
    repositoryRoot: input.root,
    provider: input.provider,
    providerSessionId: input.providerSessionId,
    agentTurn: input.lastAssistantMessage ?? null,
    now: input.now,
  });
  return { capturePending: (await listQueuedInstructionCaptures(input.root)).length > 0 };
}
