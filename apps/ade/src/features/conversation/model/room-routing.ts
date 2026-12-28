// Routing the owner's turn in an open conversation to the agents it mentions (Lervo ADE rooms,
// "Routing").
import type { SentImage } from "@lervo/session-host-contract";

import {
  type ApplicationCommands,
  failureCode,
  RequestFailure,
  type SessionHost,
} from "../../../ports";
import { keepJoiningImages, withImages } from "./joining-images";
import type { HandingOver } from "./reply-sending";
import type { RoomMembers } from "./room-members";
import { mentionedAgents } from "./room-mention-check";
import { noteRouting } from "./room-store";

/**
 * Gives the owner's turn to the agents it mentions beyond the lead: a joined agent's running
 * session, or a session that joins with the turn. It answers the agents that took the turn when the
 * lead is not among them, so the turn does not go to the lead too, and null when the lead takes it.
 *
 * When the core cannot route the turn, also not when asked again (`mentionedAgents`), the lead
 * receives it, and the room store keeps the core's code, so the reply card says that the mentions
 * went unrouted (ADE convention, "Core failures stay visible"). A later routed turn clears it.
 *
 * `handing` hears whom the turn goes to and each agent that took it. One sent again passes over the
 * agents that have it, the lead of a first instruction too, and fails when the core cannot route it:
 * the lead may be none of the others.
 *
 * Each agent gets the turn's `images` with it. A session host that takes none with a join
 * (`joinTakesImages`) would drop them without a word, so the turn then fails before anyone has it.
 */
export async function routeTurn(input: {
  host: SessionHost;
  commands: ApplicationCommands;
  room: RoomMembers | null;
  workspaceId: string;
  leadAgentId: string;
  text: string;
  images: readonly SentImage[];
  joinTakesImages: boolean;
  handing: HandingOver;
}): Promise<readonly string[] | null> {
  const { host, commands, room, workspaceId, leadAgentId, text, images, handing } = input;
  let agents: readonly string[];
  try {
    agents = await mentionedAgents(commands, workspaceId, text);
  } catch (failure) {
    if (handing.has.length > 0) throw failure;
    noteRouting(workspaceId, failureCode(failure));
    return null;
  }
  noteRouting(workspaceId, null);
  const others = agents.filter((agentId) => agentId !== leadAgentId);
  if (others.some((id) => !handing.has.includes(id) && room?.sessionOf(id) === undefined))
    keepJoiningImages(images, input.joinTakesImages);
  const toLead = agents.includes(leadAgentId);
  const leadHasIt = handing.has.includes(leadAgentId);
  // The core no longer names the agents that lack it, and the lead does not take it twice.
  if (leadHasIt && others.length === 0) throw new RequestFailure(MENTION_GONE);
  // The lead takes the turn last, once this answers.
  if (others.length > 0) handing.to(toLead ? [...others, leadAgentId] : others);
  for (const agentId of others) {
    if (handing.has.includes(agentId)) continue;
    const member = room?.sessionOf(agentId);
    if (member !== undefined && (await delivered(host, member, text, images))) {
      handing.took(agentId);
      continue;
    }
    // An agent without a running session, such as after the session host restarted, joins with
    // the turn as its instruction; a failure to join reaches the reply card.
    keepJoiningImages(images, input.joinTakesImages);
    const turn = { workspaceId, agentId, instruction: text, ...withImages(images) };
    const joined = await commands.run("room.join", turn);
    handing.took(agentId);
    room?.follow([{ agentId, sessionId: joined.sessionId }]);
  }
  return leadHasIt || (others.length > 0 && !toLead) ? others : null;
}

/** The code of a turn sent again whose agents the core no longer names. */
const MENTION_GONE = "mention_not_found";

/** Failures of a session that took nothing, because it does not run. */
const NOT_TAKEN: ReadonlySet<string> = new Set(["session_ended", "session_not_found"]);

/**
 * Sends the turn to a joined agent's session. False when the session ended and took nothing, so
 * the agent rejoins with the turn instead, through the core. Any other failure may have reached
 * the agent, so it is not sent again: it goes back to the reply card.
 */
async function delivered(
  host: SessionHost,
  sessionId: string,
  text: string,
  images: readonly SentImage[],
): Promise<boolean> {
  try {
    await host.request({ kind: "session.send", sessionId, text, ...withImages(images) });
    return true;
  } catch (failure) {
    if (failure instanceof RequestFailure && NOT_TAKEN.has(failure.code)) return false;
    throw failure;
  }
}
