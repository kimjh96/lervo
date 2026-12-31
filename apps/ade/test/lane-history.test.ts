// A conversation with joined agents is read back to its first message: each session has pages of its
// own, and what is not read yet is never left out in silence (pli_91375aeb, pli_5664835e).
import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { useRoomStore } from "../src/features/conversation/model/room-store";
import { useConversationStore } from "../src/features/conversation/model/store";
import {
  allSaid,
  close,
  handed,
  LEAD,
  message,
  open,
  several,
  texts,
  view,
} from "./joined-sessions";

describe("the history of a conversation with joined agents", () => {
  it("shows no time that a joined agent's session is not read for, and says more exists before", async () => {
    // The lead said 40 lines in the time the joined agent said 250.
    const index = {
      [LEAD]: several(LEAD, 40, (place) => place * 60),
      ses_mina: several("ses_mina", 250, (place) => place * 10 + 1),
    };
    await open(index);
    expect(useConversationStore.getState().window.hasEarlier).toBe(false);
    expect(view().window.hasEarlier).toBe(true);
    expect(texts()).toEqual(allSaid(index).slice(-texts().length));
    expect(texts()[0]).toBe("ses_mina 150");
  });

  it("reads each session back to its first message as the reader goes up, and only the one that is behind", async () => {
    const index = {
      [LEAD]: several(LEAD, 40, (place) => place * 60),
      ses_mina: several("ses_mina", 250, (place) => place * 10 + 1),
      ses_noel: several("ses_noel", 120, (place) => place * 20 + 2),
    };
    const { host, reads } = await open(index);
    reads.readerAtLiveEnd(false);
    host.asked.length = 0;
    await reads.loadEarlier();
    // One page a request: the one that let the conversation show more.
    expect(host.asked).toEqual(["ses_mina before"]);
    for (let page = 0; view().window.hasEarlier && page < 10; page += 1) await reads.loadEarlier();
    expect(host.asked).toEqual(["ses_mina before", "ses_mina before", "ses_noel before"]);
    expect(texts()).toEqual(allSaid(index));
    host.asked.length = 0;
    await reads.loadEarlier();
    expect(host.asked).toEqual([]);
  });

  it("leaves out nothing between what it shows, however the sessions' times fall together", async () => {
    // A small generator, so a run that fails is the same run again.
    let seed = 91;
    const random = (below: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return Math.floor((seed / 2 ** 31) * below);
    };
    for (let round = 0; round < 40; round += 1) {
      const index: Record<string, ConversationItem[]> = {};
      let clock = 0;
      for (const sessionId of [LEAD, "ses_a", "ses_b", "ses_c"]) {
        let at = random(400) * 1_000;
        index[sessionId] = Array.from({ length: random(330) }, (_, place) => {
          at += 1 + random(random(4) === 0 ? 4_000 : 40) * 4;
          clock = Math.max(clock, at);
          return random(3) === 0 && sessionId !== LEAD
            ? handed(place, at)
            : message(sessionId, place, at);
        });
      }
      const { reads } = await open(index);
      reads.readerAtLiveEnd(false);
      const said = allSaid(index);
      for (let page = 0; page < 20; page += 1) {
        const shown = texts();
        const held = shown.length;
        const same = (one: readonly string[]) => one.toSorted().join("\n");
        expect(same(shown), `round ${round}, page ${page}`).toBe(
          same(said.slice(said.length - held)),
        );
        if (!view().window.hasEarlier) break;
        await reads.loadEarlier();
        // A request that brought no row would leave the list with nothing to ask again for.
        if (view().window.hasEarlier) expect(texts().length).toBeGreaterThan(held);
      }
      expect(texts()).toHaveLength(said.length);
      close();
    }
  });

  it("goes on past a page that shows in no row", async () => {
    const index = {
      [LEAD]: several(LEAD, 2, (place) => place * 5_000),
      ses_mina: Array.from({ length: 250 }, (_, place) =>
        place >= 30 && place < 150
          ? handed(place, place * 10 + 1)
          : message("ses_mina", place, place * 10 + 1),
      ),
    };
    const { host, reads } = await open(index);
    reads.readerAtLiveEnd(false);
    host.asked.length = 0;
    await reads.loadEarlier();
    expect(host.asked).toEqual(["ses_mina before", "ses_mina before"]);
    expect(texts()).toEqual(allSaid(index));
  });

  it("says that a joined agent's earlier page could not be read, and reads it only when asked again", async () => {
    const index = {
      [LEAD]: several(LEAD, 40, (place) => place * 60),
      ses_mina: several("ses_mina", 250, (place) => place * 10 + 1),
    };
    const { host, reads } = await open(index);
    reads.readerAtLiveEnd(false);
    host.failing.set("ses_mina", "request_timeout");
    await reads.loadEarlier();
    expect(useRoomStore.getState().earlierFailure).toEqual({
      sessionId: "ses_mina",
      before: "itm_150",
      code: "request_timeout",
    });
    expect(view().window.hasEarlier).toBe(true);
    host.failing.clear();
    host.asked.length = 0;
    await reads.loadEarlier();
    expect(host.asked).toEqual([]);
    await reads.retryEarlier();
    expect(host.asked).toEqual(["ses_mina before"]);
    expect(useRoomStore.getState().earlierFailure).toBeNull();
    expect(texts()[0]).toBe("ses_mina 50");
  });

  it("knows who asked a question said before the time it shows", async () => {
    const question: ConversationItem = {
      kind: "question",
      itemId: "itm_0",
      createdAtMs: 5,
      state: "streaming",
      questionId: "que_1",
      questions: [],
      outcome: null,
    } as unknown as ConversationItem;
    const index = {
      [LEAD]: several(LEAD, 250, (place) => place * 10 + 20),
      ses_mina: [question],
    };
    await open(index);
    const { window, speakers, lanes } = view();
    expect(window.items.map(({ itemId }) => itemId)).not.toContain("ses_mina:itm_0");
    expect(speakers.get("ses_mina:itm_0")).toBe("agt_ses_mina");
    expect(lanes.map(({ itemId }) => itemId)).toContain("ses_mina:itm_0");
  });
});
