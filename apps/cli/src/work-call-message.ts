// Whose words a call carries, and which (ADR-0700): the change that calls, as the conversation
// shows its author. The words are the ones kept with that change, or its turn read back from the
// transcript; never the agent's latest words, which may be another turn's (pli_51776478).
import { partyName, sameParty, type WorkCall, type WorkParty } from "@lervo/repository-knowledge";

import type { RoomContext } from "./room-delivery.js";
import { addressedBy, type Addressed } from "./room-turn.js";
import type { WorkCallMessage } from "./work-call-text.js";

/** What reads the turn of the change back, keeping the earlier messages `addressed` accepts. */
export type ReadBack = (addressed: Addressed) => Promise<string | null> | null;

/**
 * What the change that calls said. A change of the owner or of the called agent is Lervo's own
 * word; an agent's change carries the conversation's opening, the words kept with the change, or
 * else its turn read back.
 */
export async function callMessage(
  contextOf: (workspaceId: string) => Promise<RoomContext | null>,
  change: {
    readonly by: WorkParty | undefined;
    readonly call: WorkCall;
    readonly opening: string | null;
    /** The words that came with the change, or else those kept from its turn's end. */
    readonly kept: string | null;
  },
  readBack: ReadBack,
): Promise<WorkCallMessage> {
  const { by, call, opening, kept } = change;
  if (by === undefined || by.kind !== "agent" || sameParty(by, call.agent))
    return { from: null, text: "Lervo gives you this work again." };
  // A closed conversation may not load any more; the called agent's knows the same team.
  const context = (await contextOf(by.workspaceId)) ?? (await contextOf(call.agent.workspaceId));
  const text =
    opening ??
    kept ??
    (await readBack(addressedBy(context?.team ?? [], by.agentId))) ??
    "Lervo could not read the message back. Ask for it on this record if you need it.";
  const member = context?.team.find(({ agentId }) => agentId === by.agentId);
  return {
    from: { name: member?.displayName ?? by.agentId, role: member?.roleName ?? "Agent" },
    text,
    ...(by.workspaceId === call.agent.workspaceId ? {} : { source: by.workspaceId }),
  };
}

/** A party as the conversation names it: an agent by its display name. */
export function nameOf(context: RoomContext, party: WorkParty): string {
  if (party.kind !== "agent") return partyName(party);
  const member = context.team.find(({ agentId }) => agentId === party.agentId);
  return member?.displayName ?? party.agentId;
}
