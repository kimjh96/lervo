// A conversation an agent starts for work of its own (Lervo ADE rooms, "How an agent starts a
// conversation"). The worktree and the lead's launch are prepared here, and the lead is given the
// work as a record (ADR-0700); its call opens the session when the agent's turn ends.
import { CommandFailure } from "./command-error-output.js";
import { hostedLaunchRecordsPath, latestHostedLaunchOfAgent } from "./hosted-launch-records.js";
import { conversationsStartedBy } from "./hosted-launch-conversations.js";
import { AGENT_STARTS_PER_HOUR, pendingStartsPath, recordPendingStart } from "./room-starts.js";
import {
  startWorkspaceFromInstruction,
  type WorkspaceStartOptions,
} from "./workspace-launch-service.js";
import { titleFor, type WorkspaceStartResult } from "./workspace-start.js";
import { givesWorkThere, type GiveWork } from "./workspace-start-work.js";

const HOUR_MS = 60 * 60 * 1000;

/**
 * Starts a conversation that `lead` leads, or `startedBy` itself (ADR-0657). Only the calling
 * session's own agent may start one (`agent_not_caller`), for itself or any active teammate, and
 * at most {@link AGENT_STARTS_PER_HOUR} an hour (`conversation_start_limited`).
 */
const WORKSPACE_ID = /^wsp_[a-f0-9]{24}$/u;

export async function startAgentConversation(
  options: WorkspaceStartOptions & {
    readonly startedBy: string;
    readonly lead?: string;
    /** When the work is finished, as its record says. */
    readonly doneWhen: string;
    /** The owner's message the work comes from, as `--from` says it. */
    readonly from: string | undefined;
    /** The starter's record this work is a step of; without it, the work is a record of its own. */
    readonly parentId?: string;
  },
  environment: NodeJS.ProcessEnv = process.env,
  now = new Date(),
  gives: typeof givesWorkThere = givesWorkThere,
): Promise<WorkspaceStartResult> {
  if (environment.LERVO_AGENT_ID !== options.startedBy)
    throw new CommandFailure(
      "agent_not_caller",
      "An agent starts a conversation only as itself, from its own session.",
    );
  const started = (
    await conversationsStartedBy(hostedLaunchRecordsPath(environment), options.startedBy)
  ).filter((record) => now.getTime() - Date.parse(record.preparedAt) < HOUR_MS);
  if (started.length >= AGENT_STARTS_PER_HOUR)
    throw new CommandFailure(
      "conversation_start_limited",
      `An agent starts at most ${AGENT_STARTS_PER_HOUR} conversations an hour.`,
    );
  // The session host that opens the conversation is the one the agent's own session runs in, so
  // the new conversation answers questions with choices exactly when the agent's session does.
  const own = await latestHostedLaunchOfAgent(
    hostedLaunchRecordsPath(environment),
    options.startedBy,
  );
  const lead = options.lead ?? options.startedBy;
  const { lead: _lead, doneWhen, from, parentId = null, ...start } = options;
  const title = titleFor(options.title ?? options.instruction);
  // Refused before anything is prepared: a conversation nobody is called for would only wait.
  const give: GiveWork = await gives(
    {
      repository: options.repository,
      agentId: lead,
      title,
      doneWhen,
      parentId,
      from,
      ...(options.provider === undefined ? {} : { provider: options.provider }),
      now,
    },
    environment,
  );
  // A conversation an agent starts from another is that conversation's sub-conversation: it nests
  // under it, and its reports to the starter go there (ADR-0666).
  const parent = environment.LERVO_CONVERSATION_ID;
  const result = await startWorkspaceFromInstruction({
    ...start,
    participants: [lead],
    ...(parent !== undefined && WORKSPACE_ID.test(parent) ? { parent } : {}),
    ...(own?.questions === true ? { questions: true } : {}),
  });
  // The first turn is there before the record that calls its lead.
  await recordPendingStart(pendingStartsPath(environment), {
    workspaceId: result.workspaceId,
    agentId: lead,
    title,
    text: options.instruction,
    preparedAt: now.toISOString(),
  });
  const uncounted = await give(result.workspaceId);
  return uncounted === "" ? result : { ...result, notes: uncounted.split("\n") };
}
