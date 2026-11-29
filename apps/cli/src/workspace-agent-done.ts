// A sub-conversation's lead declaring its work done (ADR-0666): the conversation's profile records
// when, and the interface closes it once none of its sessions works, so finished sub-conversations
// never pile up under their parent.
import { CommandFailure } from "./command-error-output.js";
import {
  changeHostedConversationProfile,
  hostedConversationProfilesPath,
} from "./hosted-conversation-profiles.js";
import {
  hostedLaunchRecordsPath,
  hostedWorkspaceIds,
  isConversationLead,
  latestHostedLaunch,
} from "./hosted-launch-records.js";

export interface WorkspaceDoneResult {
  readonly schemaVersion: 1;
  readonly status: "done";
  readonly workspaceId: string;
  readonly doneAt: string;
}

/**
 * Marks the calling session's sub-conversation done. Only its lead may (`agent_not_lead`), and
 * only a sub-conversation is closed this way (`conversation_not_sub`): a conversation the owner
 * opened stays until the owner closes it.
 */
export async function markConversationDone(
  environment: NodeJS.ProcessEnv = process.env,
  now = new Date(),
): Promise<WorkspaceDoneResult> {
  const workspaceId = environment.LERVO_CONVERSATION_ID;
  const agentId = environment.LERVO_AGENT_ID;
  if (workspaceId === undefined || agentId === undefined)
    throw new CommandFailure(
      "agent_not_lead",
      "Only a sub-conversation's lead, from its own session, declares its work done.",
    );
  const path = hostedLaunchRecordsPath(environment);
  const lead = await latestHostedLaunch(path, workspaceId);
  if (lead === null || !isConversationLead(lead, workspaceId) || lead.agentId !== agentId)
    throw new CommandFailure(
      "agent_not_lead",
      "Only a sub-conversation's lead, from its own session, declares its work done.",
    );
  if (lead.parent === undefined)
    throw new CommandFailure(
      "conversation_not_sub",
      "This conversation was not started from another, so the owner closes it.",
    );
  const profile = await changeHostedConversationProfile(
    hostedConversationProfilesPath(environment),
    workspaceId,
    { done: true },
    await hostedWorkspaceIds(path),
    now,
  );
  return {
    schemaVersion: 1,
    status: "done",
    workspaceId,
    doneAt: profile?.doneAt ?? now.toISOString(),
  };
}
