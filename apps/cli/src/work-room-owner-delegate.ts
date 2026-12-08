// ADR-0768: who the work room calls on what the owner holds. It is the owner's delegate (ADR-0765),
// in the conversation where it last started a session that was not removed since.
import { listAgents } from "@lervo/agent-workforce";
import type { WorkAgent } from "@lervo/repository-knowledge";

import { hostedLaunchRecordsPath, readHostedLaunchRecords } from "./hosted-launch-records.js";
import { isOwnerDelegate } from "./work-owner-delegate.js";

/**
 * The owner's delegate in the repository at `root`, as the party a call reaches, or null when the
 * project has none or it has no conversation left. A registry that does not read throws, so the
 * caller says why no call went out.
 */
export async function ownerDelegateParty(
  root: string,
  launches: string = hostedLaunchRecordsPath(),
): Promise<WorkAgent | null> {
  const agents = await listAgents(root, { readOnly: true });
  const delegate = agents.find(({ agentId }) => isOwnerDelegate(agents, agentId));
  if (delegate === undefined) return null;
  const { agentId } = delegate;
  const launch = (await readHostedLaunchRecords(launches)).findLast(
    (record) => record.agentId === agentId && record.retiredAt === undefined,
  );
  return launch === undefined ? null : { kind: "agent", agentId, workspaceId: launch.workspaceId };
}
