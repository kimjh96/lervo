// Routing a new conversation's first turn (Lervo ADE rooms, "Routing"). The start screen loads this
// module, so it holds nothing an open conversation alone needs.
import { type ApplicationCommands, failureCode, type PreparedImage } from "../../../ports";
import { sentImages } from "./images";
import { withImages } from "./joining-images";
import { mentionedAgents } from "./room-mention-check";
import { noteRouting, noteUnreached } from "./room-store";

/**
 * Gives a new conversation's first turn to the agents it mentions beyond the lead, as any later
 * turn of the owner's (Lervo ADE rooms, "Routing"). The lead's session starts from the turn
 * itself; each other mentioned agent joins with it and its `images` as a member (ADR-0661), once
 * the caller knows that the session host takes them (`keepJoiningImages`). A core that cannot
 * route leaves the turn with the lead, and the room store keeps its code for this conversation.
 *
 * It never fails: the work exists, so an agent that cannot join is the conversation's to show. The
 * turn stops there, as a reply to several agents does, and the room store keeps it with who has it
 * until the conversation takes it over (`ReplyOutbox.takeOver`).
 */
export async function routeFirstTurn(input: {
  commands: ApplicationCommands;
  workspaceId: string;
  leadAgentId: string;
  text: string;
  images: readonly PreparedImage[];
}): Promise<void> {
  const { commands, workspaceId, leadAgentId, text, images } = input;
  let agents: readonly string[];
  try {
    agents = await mentionedAgents(commands, workspaceId, text);
  } catch (failure) {
    noteRouting(workspaceId, failureCode(failure));
    return;
  }
  const to = agents.filter((agent) => agent !== leadAgentId);
  const has = [leadAgentId];
  for (const agentId of to) {
    const turn = { workspaceId, agentId, instruction: text, ...withImages(sentImages(images)) };
    try {
      await commands.run("room.join", turn);
    } catch (failure) {
      noteUnreached(workspaceId, { text, images, to, has, failure });
      return;
    }
    has.push(agentId);
  }
}
