// Routing a new conversation's first turn (Lervo ADE rooms, "Routing"). It loads as a chunk of its
// own (`first-turn.ts`), because it brings the outbox that an open conversation sends through.
import {
  type ApplicationCommands,
  type Drafts,
  failureCode,
  type PreparedImage,
} from "../../../ports";
import { sentImages } from "./images";
import { withImages } from "./joining-images";
import type { LentImages } from "./kept-images";
import { outboxFor, replyDraftKey } from "./outboxes";
import { leadOr, mentionedAgents } from "./room-mention-check";
import { noteRouting } from "./room-store";

/** A conversation's first turn, and the agent whose session started from it. */
export interface FirstTurn {
  readonly commands: ApplicationCommands;
  readonly drafts: Drafts;
  readonly workspaceId: string;
  /** Null when the work started without an agent. */
  readonly leadAgentId: string | null;
  readonly text: string;
  readonly images: readonly PreparedImage[];
  readonly lent: LentImages;
  /** The conversation has stored the turn, so the start no longer has to. */
  readonly taken: () => void;
}

/**
 * Gives a new conversation's first turn to the agents it mentions beyond the lead, as any later
 * turn of the owner's (Lervo ADE rooms, "Routing"). The lead's session starts from the turn
 * itself; each other mentioned agent joins with it and its `images` as a member (ADR-0661), once
 * the caller knows that the session host takes them (`keepJoiningImages`). A core that cannot
 * route leaves the turn with the lead, and the room store keeps its code for this conversation.
 *
 * It never fails: the work exists, so an agent that cannot join is the conversation's to show. The
 * turn waits in the conversation's outbox from before the core is asked until every agent has it,
 * as a reply to several agents does, so an app that ends meanwhile still says who may lack it.
 */
export async function routeFirstTurn(turn: FirstTurn): Promise<void> {
  const { commands, drafts, workspaceId, text, images } = turn;
  const leadAgentId = leadOr(turn.leadAgentId);
  const first = { ...turn, leadAgentId };
  await outboxFor(drafts, replyDraftKey(workspaceId)).handOver(first, async (handing) => {
    turn.taken();
    let agents: readonly string[];
    try {
      agents = await mentionedAgents(commands, workspaceId, text);
    } catch (failure) {
      noteRouting(workspaceId, failureCode(failure));
      return;
    }
    const others = agents.filter((agent) => agent !== leadAgentId);
    if (others.length > 0) handing.to(others);
    for (const agentId of others) {
      await commands.run("room.join", {
        workspaceId,
        agentId,
        instruction: text,
        ...withImages(sentImages(images)),
      });
      handing.took(agentId);
    }
  });
}
