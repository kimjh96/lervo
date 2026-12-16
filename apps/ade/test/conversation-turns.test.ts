import type { ConversationItem } from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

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

describe("turns in the conversation", () => {
  it("keeps a reply sent while the agent worked queued until the agent's next item", () => {
    const sent = [user("u1", 1_000), agent("a1", 2_000), user("u2", 3_000)];
    expect([...queuedReplies(sent, 2_500)]).toEqual(["u2"]);
    expect([...queuedReplies([...sent, notice("n1", 3_100, "turn_stopped")], 2_500)]).toEqual([
      "u2",
    ]);
    expect(queuedReplies([...sent, agent("a2", 4_000)], 2_500).size).toBe(0);
    expect(queuedReplies(sent, null).size).toBe(0);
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
    const tool = (id: string): ConversationItem => ({
      kind: "tool_activity",
      itemId: id,
      createdAtMs: 1,
      state: "complete",
      tool: { name: "Read", status: "succeeded", calls: 1 },
    });
    const items = [tool("t1"), notice("n1", 2, "context_compacted"), agent("a1", 3), tool("t2")];
    expect(followedKind(items, 2)).toBe("tool_activity");
    expect(followedKind([tool("t1"), notice("n1", 2, "context_compacted"), tool("t2")], 2)).toBe(
      "tool_activity",
    );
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
