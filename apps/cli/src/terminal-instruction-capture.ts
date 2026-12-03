import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import {
  countUnreadTerminalText,
  listAssessableInstructionCaptures,
  recordPrecedingAgentTurn,
} from "@lervo/repository-knowledge-runtime";

import { hostedLaunchOfSession, hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { lookUpSessionAgent } from "./session-agent.js";
import type { TerminalWorkspaceBinding } from "./terminal-workspace-lifecycle.js";

/**
 * Whether the session's turns come from the app. What the owner writes there the core keeps by its
 * number (`keepOwnerWords`); every other text in it is an agent's or Lervo's. A session whose launch
 * record cannot be read may be one of those.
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
 * Counts a text given to a session in a terminal. It is read for no rule: nothing proves that the
 * owner wrote it. What the owner writes in the app the core keeps by its number, so a text there is
 * not counted, and neither is one in an assignment workspace.
 */
export async function countTerminalText(input: {
  root: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  workspaceBinding: TerminalWorkspaceBinding | null;
  now: Date;
}): Promise<void> {
  if (input.workspaceBinding !== null) return;
  if (await saidInApp(input.provider, input.providerSessionId)) return;
  await countUnreadTerminalText(input.root, input.now);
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
  return { capturePending: (await listAssessableInstructionCaptures(input.root)).length > 0 };
}
