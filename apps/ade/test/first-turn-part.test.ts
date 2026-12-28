// The part that routes a first turn loads as a chunk of its own. Without it the lead alone has the
// turn, and the conversation must say so.
import { expect, it, vi } from "vitest";

import { giveFirstTurn } from "../src/features/conversation/model";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import { noImages, storedDrafts } from "./stored-drafts";

vi.mock("../src/features/conversation/model/room-first-turn", () => {
  throw new Error("The part is missing.");
});

it("says with its code that the mentions went unrouted when the part could not load", async () => {
  const run = vi.fn();
  const turn = {
    commands: { run } as never,
    drafts: storedDrafts(),
    leadAgentId: "agt_lead",
    images: [],
    lent: noImages,
    taken: () => undefined,
  };
  await giveFirstTurn({ ...turn, workspaceId: "wsp_1", text: "@Arin split this" });
  await giveFirstTurn({ ...turn, workspaceId: "wsp_2", text: "split this" });
  expect(useRoomStore.getState().unrouted).toEqual({ wsp_1: "view_unavailable" });
  expect(run).not.toHaveBeenCalled();
});
