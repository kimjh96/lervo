// Where a retired agent's work goes (ADR-0700): every record of it, in every conversation, in one
// move. The agent is retired first, so a failure leaves work that waits in the owner's list, never
// an agent that still takes it.
import { CommandFailure } from "./command-error-output.js";
import { agentParties, moveWorkOf, readWork, retireParties } from "./conversation-work.js";
import { hostedLaunchRecordsPath, latestHostedLaunch } from "./hosted-launch-records.js";

export async function handOnAgentWork(
  root: string,
  agentId: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const records = hostedLaunchRecordsPath(environment);
  const move = async () => {
    const parties = agentParties(await readWork(root), agentId);
    if (parties.length === 0) return;
    const withLeads = await Promise.all(
      parties.map(async (party) => {
        const lead = (await latestHostedLaunch(records, party.workspaceId))?.agentId;
        return { party, lead: lead === undefined ? party : { ...party, agentId: lead } };
      }),
    );
    await moveWorkOf(root, (ledger) => retireParties(ledger, withLeads), new Date());
  };
  await move()
    .catch(move)
    .catch(() => {
      throw new CommandFailure(
        "work_not_handed_on",
        "The agent is retired, but Lervo could not hand its work on. The owner's list shows the work that waits; retire it again to retry.",
        { agentId },
      );
    });
}
