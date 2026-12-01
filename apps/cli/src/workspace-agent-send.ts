// Work an agent sends to a conversation a teammate already leads (ADR-0657): the request waits
// beside the pending starts and reaches the lead, as the sender's message, when the sender's turn
// ends, so the work goes on where its owner already holds the context.
import { CommandFailure } from "./command-error-output.js";
import {
  hostedConversationProfilesPath,
  ownerConversationTitle,
} from "./hosted-conversation-profiles.js";
import { isConversationLead, roomSessionRecords } from "./hosted-launch-records.js";
import {
  AGENT_SENDS_PER_HOUR,
  pendingSendsPath,
  type SendRelation,
  recordPendingSend,
  SELF_SEND_CHAIN_LIMIT,
  selfSendChain,
} from "./room-sends.js";
import { locateWorkspaceSession } from "./workspace-launch-service.js";
import { resolveParticipants } from "./workspace-participants.js";
import { workstreamTitle } from "./workstream-title.js";

export interface WorkspaceSendResult {
  readonly schemaVersion: 1;
  readonly status: "queued";
  readonly sendId: string;
  readonly workspaceId: string;
  /** The lead the work goes to. */
  readonly agentId: string;
}

/**
 * Queues `text` for the lead of `workspaceId`. Only the calling session's own agent may send
 * (`agent_not_caller`), to a conversation an active teammate leads (`send_target_invalid`,
 * `participant_invalid`), at most {@link AGENT_SENDS_PER_HOUR} an hour
 * (`conversation_send_limited`). The caller may lead it too when it sends from another
 * conversation's session (ADR-0670); never to its own conversation, or from a session that names
 * none (`send_target_self`), and at most {@link SELF_SEND_CHAIN_LIMIT} times in a row between the
 * two (`conversation_send_loop_limited`).
 */
export async function sendToConversation(
  options: { readonly workspaceId: string; readonly from: string; readonly text: string },
  environment: NodeJS.ProcessEnv = process.env,
  now = new Date(),
): Promise<WorkspaceSendResult> {
  if (environment.LERVO_AGENT_ID !== options.from)
    throw new CommandFailure(
      "agent_not_caller",
      "An agent sends work only as itself, from its own session.",
    );
  const { path, previous, workingDirectory, repositoryRoot } = await locateWorkspaceSession(
    options.workspaceId,
    "resume",
  );
  const lead = (await roomSessionRecords(path, options.workspaceId)).find(
    (record) => isConversationLead(record, options.workspaceId) && record.agentId !== undefined,
  );
  if (lead?.agentId === undefined)
    throw new CommandFailure("send_target_invalid", "No agent leads that conversation.");
  const sends = pendingSendsPath(environment);
  const from =
    lead.agentId === options.from
      ? await ownOtherConversation(
          { workspaceId: options.workspaceId, records: path, lead },
          sends,
          environment,
          now,
        )
      : undefined;
  // The sender and the lead are both active teammates of the conversation's project.
  await resolveParticipants(repositoryRoot, [...new Set([options.from, lead.agentId])]);
  const send = await recordPendingSend(
    sends,
    {
      workspaceId: options.workspaceId,
      agentId: lead.agentId,
      sessionId: lead.sessionId,
      title: await conversationTitle(options.workspaceId, environment, workingDirectory, previous),
      sentBy: options.from,
      text: options.text,
      ...(from === undefined ? {} : { from }),
    },
    now,
  );
  if (send === null)
    throw new CommandFailure(
      "conversation_send_limited",
      `An agent sends work at most ${AGENT_SENDS_PER_HOUR} times an hour.`,
    );
  return {
    schemaVersion: 1,
    status: "queued",
    sendId: send.sendId,
    workspaceId: send.workspaceId,
    agentId: send.agentId,
  };
}

async function conversationTitle(
  workspaceId: string,
  environment: NodeJS.ProcessEnv,
  workingDirectory?: string,
  previous?: { readonly branch: string },
): Promise<string> {
  return (
    (await ownerConversationTitle(hostedConversationProfilesPath(environment), workspaceId)) ??
    (workingDirectory === undefined ? null : await workstreamTitle(workingDirectory)) ??
    previous?.branch ??
    workspaceId
  );
}

const refusedSelf = () =>
  new CommandFailure(
    "send_target_self",
    "You lead that conversation from this session; do the work here yourself.",
  );

/**
 * The calling session's conversation, when its agent sends to another conversation it leads
 * (ADR-0670). A hosted session names its conversation in `LERVO_CONVERSATION_ID` from its launch,
 * and a lead's session belongs to the conversation it launched for, so a different conversation
 * means a different session; the lead's recorded session is also checked against the caller's own.
 * A session that names no conversation, such as a terminal one, cannot show that and is refused.
 */
async function ownOtherConversation(
  target: {
    readonly workspaceId: string;
    readonly records: string;
    readonly lead: { readonly sessionId: string; readonly parent?: string };
  },
  sends: string,
  environment: NodeJS.ProcessEnv,
  now: Date,
): Promise<{
  readonly workspaceId: string;
  readonly title: string;
  readonly relation: SendRelation;
}> {
  const caller = environment.LERVO_CONVERSATION_ID;
  const agentId = environment.LERVO_AGENT_ID ?? "";
  if (caller === undefined || caller.length === 0 || caller === target.workspaceId)
    throw refusedSelf();
  const own = (await roomSessionRecords(target.records, caller)).find(
    (record) => record.agentId === agentId,
  );
  // Without its own record the caller cannot show that the lead's session is another one.
  if (own === undefined || own.sessionId === target.lead.sessionId) throw refusedSelf();
  if (
    (await selfSendChain(sends, agentId, { from: caller, to: target.workspaceId }, now)) >=
    SELF_SEND_CHAIN_LIMIT
  )
    throw new CommandFailure(
      "conversation_send_loop_limited",
      `Your conversations already sent each other work ${SELF_SEND_CHAIN_LIMIT} times in a row; do the next step here. The run ends when the owner speaks or another agent sends in one of them, or an hour after it began.`,
    );
  // Read from the sub-conversation links ADR-0666 already records, never stored anew.
  const relation: SendRelation =
    own?.parent === target.workspaceId ? "sub" : target.lead.parent === caller ? "parent" : "own";
  return { workspaceId: caller, title: await conversationTitle(caller, environment), relation };
}
