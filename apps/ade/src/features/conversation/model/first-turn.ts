// A new conversation's first turn, as the start screen gives it. What routes it loads as soon as the
// interface starts, in a chunk of its own, so the start screen's JavaScript stays within its budget.
import { VIEW_UNAVAILABLE, viewChunk } from "../../../chunks";
import type { FirstTurn } from "./room-first-turn";
import { goesToLead } from "./room-mention-check";
import { noteRouting } from "./room-store";

const routing = viewChunk(() =>
  import("./room-first-turn").then((module) => module.routeFirstTurn),
);

void routing.load();

/**
 * Routes a first turn that may mention agents (`routeFirstTurn`). When the part that routes it could
 * not load, the lead alone has the turn, and the conversation says so with the code.
 */
export async function giveFirstTurn(turn: FirstTurn): Promise<void> {
  if (goesToLead(turn.text)) return;
  const route = await routing.load();
  if (route === null) noteRouting(turn.workspaceId, VIEW_UNAVAILABLE);
  else await route(turn);
}
