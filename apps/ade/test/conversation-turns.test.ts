import type { ConversationItem } from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { type MemberLane, roomView } from "../src/features/conversation/model/room";
import { queuedReplies } from "../src/features/conversation/model/turns";
import { followedKind, showsNothing } from "../src/features/conversation/model/shown-items";
import { ConversationItemView } from "../src/features/conversation/view/renderers";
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
const ben = (items: readonly ConversationItem[]): MemberLane => ({
  agentId: "agt_ben",
  sessionId: "ses_ben",
  window: windowOf(items),
});

describe("turns in the conversation", () => {
  it("keeps a reply sent while the agent worked queued until the agent's next item", () => {
    const alone = (items: ConversationItem[]) => roomView(windowOf(items), "agt_ada", []);
    const sent = [user("u1", 1_000), agent("a1", 2_000), user("u2", 3_000)];
    expect([...queuedReplies(alone(sent), 2_500)]).toEqual(["u2"]);
    const stopped = alone([...sent, notice("n1", 3_100, "turn_stopped")]);
    expect([...queuedReplies(stopped, 2_500)]).toEqual(["u2"]);
    expect(queuedReplies(alone([...sent, agent("a2", 4_000)]), 2_500).size).toBe(0);
    expect(queuedReplies(alone(sent), null).size).toBe(0);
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
    expect([...queuedReplies(roomView(windowOf(lead), "agt_ada", [spoke]), 2_500)]).toEqual(["u2"]);
    const answered = roomView(windowOf([...lead, tool("a2", 4_000)]), "agt_ada", [spoke]);
    expect(queuedReplies(answered, 2_500).size).toBe(0);
  });

  it("keeps a reply to several agents queued, by the copy shown, until each has answered", () => {
    const joined = ben([user("u2", 3_000)]);
    const copy = { ...user("u2", 3_050) };
    const both = roomView(windowOf([copy]), "agt_ada", [joined]);
    expect([...queuedReplies(both, 2_500)]).toEqual(["ses_ben:u2"]);
    const leads = roomView(windowOf([copy, agent("a2", 4_000)]), "agt_ada", [joined]);
    expect([...queuedReplies(leads, 2_500)]).toEqual(["ses_ben:u2"]);
    const each = roomView(windowOf([copy, agent("a2", 4_000)]), "agt_ada", [
      ben([user("u2", 3_000), agent("b1", 5_000)]),
    ]);
    expect(queuedReplies(each, 2_500).size).toBe(0);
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
