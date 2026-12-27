// Routing a new conversation's first turn (Lervo ADE rooms, "Routing"). The start screen loads this
// module, so it holds nothing an open conversation alone needs.
import type { SentImage } from "@lervo/session-host-contract";

import { type ApplicationCommands, failureCode } from "../../../ports";
import { withImages } from "./joining-images";
import { mentionedAgents } from "./room-mention-check";
import { noteRouting } from "./room-store";

/**
 * Gives a new conversation's first turn to the agents it mentions beyond the lead, as any later
 * turn of the owner's (Lervo ADE rooms, "Routing"). The lead's session starts from the turn
 * itself; each other mentioned agent joins with it and its `images` as a member (ADR-0661), once
 * the caller knows that the session host takes them (`keepJoiningImages`). A core that cannot
 * route leaves the turn with the lead, and the room store keeps its code for this conversation.
 */
export async function routeFirstTurn(input: {
  commands: ApplicationCommands;
  workspaceId: string;
  leadAgentId: string;
  text: string;
  images: readonly SentImage[];
}): Promise<void> {
  const { commands, workspaceId, leadAgentId, text, images } = input;
  let agents: readonly string[];
  try {
    agents = await mentionedAgents(commands, workspaceId, text);
  } catch (failure) {
    noteRouting(workspaceId, failureCode(failure));
    return;
  }
  for (const agentId of agents.filter((agent) => agent !== leadAgentId))
    await commands.run("room.join", {
      workspaceId,
      agentId,
      instruction: text,
      ...withImages(images),
    });
}
