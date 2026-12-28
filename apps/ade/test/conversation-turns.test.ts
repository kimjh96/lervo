import type { ConversationItem } from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { LEAD_LANE } from "../src/features/conversation/model/questions";
import { type MemberLane, type RoomView, roomView } from "../src/features/conversation/model/room";
import {
  NOTHING_QUEUED,
  queuedReplies,
  type QueuedSince,
  replied,
  stillQueued,
} from "../src/features/conversation/model/turns";
import { followedKind, showsNothing } from "../src/features/conversation/model/shown-items";
import { ConversationItemView } from "../src/features/conversation/view/ConversationItemView/ConversationItemView";
import { everyMessage } from "./every-message";

const user = (id: string, at: number): ConversationItem => ({
  kind: "user_message",
  itemId: id,
  createdAtMs: at,
  state: "complete",
  text: id,
});
const agent = (id: string, at: number): ConversationItem => ({
  kind: "agent_message",
  itemId: id,
  createdAtMs: at,
  state: "complete",
  text: id,
});
const notice = (id: string, at: number, code: string): ConversationItem => ({
  kind: "lervo_notice",
  itemId: id,
  createdAtMs: at,
  state: "complete",
  code,
  parameters: { trigger: "auto" },
});

const tool = (id: string, at: number): ConversationItem => ({
  kind: "tool_activity",
  itemId: id,
  createdAtMs: at,
  state: "complete",
  tool: { name: "Read", status: "succeeded", calls: 1 },
});
const windowOf = (items: readonly ConversationItem[]) => ({
  items: [...items],
  hasEarlier: false,
  hasLater: false,
});
const BEN = "ses_ben";
const ben = (items: readonly ConversationItem[]): MemberLane => ({
  agentId: "agt_ben",
  sessionId: BEN,
  window: windowOf(items),
});

describe("turns in the conversation", () => {
  /** The lead's turn runs, and the owner replied in it. */
  const leadQueued = replied(NOTHING_QUEUED, [LEAD_LANE], 2_500);
  const marked = (room: RoomView, since: QueuedSince) => [...queuedReplies(room, since)];
  const alone = (items: ConversationItem[]) => roomView(windowOf(items), "agt_ada", []);

  it("keeps a reply sent while the agent worked queued until the agent's next item", () => {
    const sent = [user("u1", 1_000), agent("a1", 2_000), user("u2", 3_000)];
    expect(marked(alone(sent), leadQueued)).toEqual(["u2"]);
    const stopped = alone([...sent, notice("n1", 3_100, "turn_stopped")]);
    expect(marked(stopped, leadQueued)).toEqual(["u2"]);
    expect(marked(alone([...sent, agent("a2", 4_000)]), leadQueued)).toEqual([]);
    expect(marked(alone(sent), NOTHING_QUEUED)).toEqual([]);
  });

  it("leaves the message that began the turn unmarked while the agent has said nothing", () => {
    const silent = alone([user("u1", 2_499), user("u2", 2_500)]);
    expect(marked(silent, leadQueued)).toEqual(["u2"]);
  });

  it("keeps every reply of the turn queued when another follows (Orin, pli_bd88e3c5)", () => {
    const later = replied(leadQueued, [LEAD_LANE], 12_500);
    expect(marked(alone([user("u2", 3_000), user("u3", 13_000)]), later)).toEqual(["u2", "u3"]);
  });

  it("keeps a reply queued in a room until the agent it went to answers, whoever else speaks", () => {
    const delivered: ConversationItem = {
      kind: "peer_message",
      itemId: "p1",
      createdAtMs: 3_200,
      state: "complete",
      from: "Ben",
      text: "Done.",
      origin: { workspaceId: "wsp_other" },
    };
    const lead = [agent("a1", 2_000), user("u2", 3_000), delivered];
    const spoke = ben([agent("b1", 3_100), tool("b2", 3_300)]);
    const both = replied(NOTHING_QUEUED, [LEAD_LANE, BEN], 2_500);
    expect(marked(roomView(windowOf(lead), "agt_ada", [spoke]), both)).toEqual(["u2"]);
    const answered = roomView(windowOf([...lead, tool("a2", 4_000)]), "agt_ada", [spoke]);
    expect(marked(answered, both)).toEqual([]);
  });

  it("keeps a reply to several agents queued, by the copy shown, until each has answered", () => {
    const joined = ben([user("u2", 3_000)]);
    const copy = user("u2", 3_050);
    const both = replied(NOTHING_QUEUED, [LEAD_LANE, BEN], 2_500);
    expect(marked(roomView(windowOf([copy]), "agt_ada", [joined]), both)).toEqual(["ses_ben:u2"]);
    // The lead answers and its turn ends; Ben still works and has not answered.
    const leads = roomView(windowOf([copy, agent("a2", 4_000)]), "agt_ada", [joined]);
    const bens = stillQueued(both, [BEN]);
    expect(marked(leads, bens)).toEqual(["ses_ben:u2"]);
    // Ben stops or fails without a word: his turn is over, so nothing waits for him.
    expect(marked(leads, stillQueued(bens, []))).toEqual([]);
    const each = roomView(windowOf([copy, agent("a2", 4_000)]), "agt_ada", [
      ben([user("u2", 3_000), agent("b1", 5_000)]),
    ]);
    expect(marked(each, bens)).toEqual([]);
  });

  it("queues a reply to a joined agent at work while the lead rests, and none for one at rest", () => {
    const room = roomView(windowOf([]), "agt_ada", [ben([user("u2", 3_000)])]);
    expect(marked(room, replied(NOTHING_QUEUED, [BEN], 2_500))).toEqual(["ses_ben:u2"]);
    // The reply begins Ben's turn instead of waiting in one, though the lead works.
    expect(marked(room, leadQueued)).toEqual([]);
  });

  it("keeps the same waits while every agent works, so nothing is drawn again", () => {
    expect(stillQueued(leadQueued, [LEAD_LANE, BEN])).toBe(leadQueued);
  });

  it("shows nothing for a compaction, whose record stays with the core", () => {
    // The working line says "Compacting" while it runs; the divider read as a message about the
    // conversation (owner, 2026-12-02).
    const item = notice("n1", 1, "context_compacted");
    const html = renderToStaticMarkup(
      createElement(
        IntlProvider,
        { locale: "en", messages: everyMessage },
        createElement(ConversationItemView, { item }),
      ),
    );
    expect(html).toBe("");
    expect(showsNothing(item)).toBe(true);
    expect(showsNothing(notice("n2", 2, "turn_stopped"))).toBe(false);
  });

  it("shows no line for the backed names of a message, which its mentions show (rule_5a63f674)", () => {
    expect(showsNothing(notice("n1", 1, "work_mentions"))).toBe(true);
  });

  it("shows no line for the next steps a turn named, which history keeps from earlier hosts (pli_4d6789bf)", () => {
    expect(showsNothing(notice("n1", 1, "work_next"))).toBe(true);
  });

  it("shows nothing for the mark after an answer that a hook held (ADR-0985)", () => {
    expect(showsNothing(notice("n1", 1, "answer_held"))).toBe(true);
  });

  it("sets the room above an item by the nearest item before it that shows", () => {
    // Mira, #942: a reply after a run of tools and a compaction kept a notice's room, close to
    // the run, and a compaction inside a run split it in two.
    const items = [
      tool("t1", 1),
      notice("n1", 2, "context_compacted"),
      agent("a1", 3),
      tool("t2", 4),
    ];
    expect(followedKind(items, 2)).toBe("tool_activity");
    expect(
      followedKind([tool("t1", 1), notice("n1", 2, "context_compacted"), tool("t2", 3)], 2),
    ).toBe("tool_activity");
    expect(followedKind(items, 3)).toBe("agent_message");
    expect(followedKind(items, 1)).toBe("tool_activity");
    expect(followedKind([notice("n1", 1, "context_compacted"), agent("a1", 2)], 1)).toBeUndefined();
    expect(followedKind([notice("n2", 1, "turn_stopped"), agent("a1", 2)], 1)).toBe("lervo_notice");
  });

  it("shows a message another session sent as its words, with no card (pli_2d319229)", () => {
    const html = renderToStaticMarkup(
      createElement(
        IntlProvider,
        { locale: "en", messages: everyMessage },
        createElement(ConversationItemView, {
          item: {
            kind: "peer_message",
            itemId: "p1",
            createdAtMs: 1,
            state: "complete",
            from: "lervo-b9",
            text: "v0.53.0 released.",
          },
        }),
      ),
    );
    expect(html).not.toContain("From lervo-b9");
    expect(html).toContain("v0.53.0 released.");
  });
});
