// The core's mention check (Lervo ADE rooms, "The core link and the session host"): which agents
// a turn of the owner's goes to. The start screen and an open conversation both ask it.
import { type ApplicationCommands, failureCode } from "../../../ports";

/** What every mention starts with, as the core reads them. */
const MENTION_SIGN = "@";

/** Whether a turn mentions nobody, so it goes to the lead without a question to the core. */
export const goesToLead = (text: string): boolean => !text.includes(MENTION_SIGN);

/** Stands for the lead where no agent leads, so it names no agent the core can answer. */
const NO_AGENT = "session";

/**
 * Who a turn that mentions nobody goes to: the lead, or the conversation's own session when work
 * started without an agent, as after a Product Owner that could not be hired. That session takes
 * the lead's place wherever a turn is routed, so the agents the turn mentions still get it.
 */
export const leadOr = (agentId: string | null): string => agentId ?? NO_AGENT;

/**
 * The agents the turn mentions, by the core's `room.route`. A turn that goes to the lead (`goesToLead`)
 * waits for no answer of the core's.
 *
 * A check that fails with `application_unavailable` is asked once more, after `workspace.list`:
 * the resident process ended, or the session host holds no record that the running one advertised
 * `room.route` and refused the check without sending it (ADE core link, "Failure meaning"). The
 * list starts the process and records its commands, so a session host from before it refreshed
 * that record itself answers the second check too. `room.route` only reads, so asking again is
 * safe. Any other failure is the caller's to show at once, and so is a second one. A check that
 * timed out (`application_timeout`) is not asked again: the process runs and did not answer, and
 * a second wait would hold the owner's turn for another deadline.
 */
export async function mentionedAgents(
  commands: ApplicationCommands,
  workspaceId: string,
  text: string,
): Promise<readonly string[]> {
  if (goesToLead(text)) return [];
  try {
    return (await commands.run("room.route", { workspaceId, text })).agents;
  } catch (failure) {
    if (failureCode(failure) !== "application_unavailable") throw failure;
  }
  // A list that fails too changes nothing: the second check then reports the failure.
  await commands.run("workspace.list").catch(() => undefined);
  return (await commands.run("room.route", { workspaceId, text })).agents;
}
