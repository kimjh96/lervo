import type { ConversationItem } from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { roomView } from "../src/features/conversation/model/room";
import {
  queuedReplies,
  turnEnds,
  undecidedLineFrom,
} from "../src/features/conversation/model/turns";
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
  it("ends each turn at the item before the next message, and the last once work stops", () => {
    const items = [
      user("u1", 1_000),
      agent("a1", 4_000),
      agent("a2", 9_000),
      user("u2", 20_000),
      agent("a3", 23_000),
    ];
    expect([...turnEnds(items, true).entries()]).toEqual([
      [2, { turn: "u1", elapsedMs: 8_000, window: { startedAtMs: 1_000, endedAtMs: 20_000 } }],
    ]);
    expect(turnEnds(items, false).get(4)).toEqual({
      turn: "u2",
      elapsedMs: 3_000,
      window: { startedAtMs: 20_000 },
    });
    // A message the agent has not answered ends no turn yet.
    expect(turnEnds([user("u1", 1)], false).size).toBe(0);
  });

  it("names the first item whose turn line what follows decides (pli_39f42f88)", () => {
    const items = [user("u1", 1), agent("a1", 2), user("u2", 3), agent("a2", 4)];
    // a1 ends its turn at u2 whatever follows; a2 ends one only if nothing does.
    expect(undecidedLineFrom(items)).toBe(3);
    // A line that shows nothing after the last reply leaves the reply undecided.
    expect(undecidedLineFrom([...items, notice("n1", 5, "work_mentions")])).toBe(3);
    // A message the agent has not answered ends no turn either way.
    expect(undecidedLineFrom([...items, user("u3", 5)])).toBe(5);
  });

  it("ends a turn at the last item that shows, not at a line that shows nothing (Bora, #1003)", () => {
    const items = [
      user("u1", 1_000),
      agent("a1", 4_000),
      notice("n1", 4_500, "work_mentions"),
      user("u2", 20_000),
      agent("a2", 23_000),
      notice("n2", 23_500, "work_mentions"),
    ];
    expect([...turnEnds(items, false).entries()]).toEqual([
      [1, { turn: "u1", elapsedMs: 3_000, window: { startedAtMs: 1_000, endedAtMs: 20_000 } }],
      [4, { turn: "u2", elapsedMs: 3_000, window: { startedAtMs: 20_000 } }],
    ]);
  });

  it("keeps a reply sent while the agent worked inside its turn, to the agent's stop (pli_f6518b82)", () => {
    const ended = (id: string, at: number) => notice(id, at, "turn_ended");
    const items = [
      user("u1", 1_000),
      agent("a1", 4_000),
      ended("e1", 4_100),
      user("u2", 10_000),
      agent("a2", 12_000),
      // Sent while the agent worked; the agent reads it between steps and goes on.
      user("u3", 13_000),
      agent("a3", 30_000),
      ended("e2", 30_100),
    ];
    expect([...turnEnds(items, false).entries()]).toEqual([
      [1, { turn: "u1", elapsedMs: 3_000, window: { startedAtMs: 1_000, endedAtMs: 4_100 } }],
      [6, { turn: "u2", elapsedMs: 20_000, window: { startedAtMs: 10_000, endedAtMs: 30_100 } }],
    ]);
    // While the agent still works, the reply ends nothing and no line shows early.
    expect([...turnEnds(items.slice(0, 7), true).keys()]).toEqual([1]);
    // Before the window's first mark, as a session host before the mark recorded, a message ends
    // the turn before it.
    const older = [user("u0", 0), agent("a0", 500), ...items];
    expect(turnEnds(older, false).get(1)).toMatchObject({ turn: "u0", elapsedMs: 500 });
    // Work after a mark with no message of its own, such as a turn whose message the room left
    // out, is a turn named by its first item.
    const started = [...items, agent("a4", 40_000), ended("e3", 40_100)];
    expect(turnEnds(started, false).get(8)).toMatchObject({ turn: "a4", elapsedMs: 0 });
    expect(showsNothing(ended("e4", 1))).toBe(true);
  });

  it("gives the message after a provider that ended mid-turn its own line (Orin, #1194)", () => {
    const ended = (id: string, at: number) => notice(id, at, "turn_ended");
    // The session host marks the end of a turn whose provider ended in the middle of it (a forced
    // stop or a crash) as it marks a finished turn.
    const items = [
      ended("e0", 0),
      user("u2", 1_000),
      agent("a2", 2_000),
      ended("e1", 2_500),
      user("u3", 10_000),
      agent("a3", 14_000),
      ended("e2", 14_100),
    ];
    expect([...turnEnds(items, false).entries()]).toEqual([
      [2, { turn: "u2", elapsedMs: 1_000, window: { startedAtMs: 1_000, endedAtMs: 2_500 } }],
      [5, { turn: "u3", elapsedMs: 4_000, window: { startedAtMs: 10_000, endedAtMs: 14_100 } }],
    ]);
  });

  it("keeps the lead's turn whole whatever a teammate marks, and starts one at a delivered message", () => {
    const ended = (id: string, at: number) => notice(id, at, "turn_ended");
    const peer = (id: string, at: number): ConversationItem => ({
      kind: "peer_message",
      itemId: id,
      createdAtMs: at,
      state: "complete",
      from: "Yuna",
      text: "Review the fix.",
    });
    // A joined agent's session interleaves with the lead's; its mark in the middle of the lead's
    // turn ends nothing of the lead's, and its own turns get no line.
    const items = [
      ended("e0", 0),
      ended("ses_b:e0", 0),
      user("u1", 1_000),
      agent("a1", 2_000),
      agent("ses_b:b1", 2_200),
      ended("ses_b:e1", 2_300),
      agent("a2", 4_000),
      ended("e1", 4_100),
      peer("p2", 6_000),
      agent("a3", 9_000),
      ended("e2", 9_100),
    ];
    expect([...turnEnds(items, false).entries()]).toEqual([
      [6, { turn: "u1", elapsedMs: 3_000, window: { startedAtMs: 1_000, endedAtMs: 4_100 } }],
      [9, { turn: "p2", elapsedMs: 3_000, window: { startedAtMs: 6_000, endedAtMs: 9_100 } }],
    ]);
  });

  it("gives only the lead's turns a line in a room's timeline (Orin, #1194)", () => {
    const ended = (id: string, at: number) => notice(id, at, "turn_ended");
    const window = (items: ConversationItem[]) => ({ items, hasEarlier: false, hasLater: false });
    // The owner writes to both agents; the room keeps one copy of the message, and the teammate's
    // next turn starts with a message the lead's turn delivered, which the room drops too.
    const lead = window([
      ended("e0", 0),
      user("u1", 1_000),
      agent("a1", 3_000),
      ended("e1", 3_100),
    ]);
    const member = {
      agentId: "agt_arin",
      sessionId: "ses_arin",
      window: window([
        ended("e0", 0),
        user("u1", 1_200),
        agent("b1", 2_000),
        ended("e1", 2_100),
        {
          kind: "peer_message",
          itemId: "p2",
          createdAtMs: 5_000,
          state: "complete",
          from: "Ciel",
          text: "Review it.",
        },
        agent("b2", 7_000),
        ended("e2", 7_100),
      ]),
    };
    const items = roomView(lead, "agt_ciel", [member]).window.items;
    expect(items.map((each) => each.itemId)).not.toContain("ses_arin:p2");
    // A teammate's records are its own session's, which the turn summary does not read, and the
    // room shows no message that started its turns, so they get no line.
    const ends = [...turnEnds(items, false).values()].map((end) => [end.turn, end.elapsedMs]);
    expect(ends).toEqual([["u1", 2_000]]);
  });

  it("keeps the answer to a question with choices within the turn that asked it", () => {
    const asked: ConversationItem = {
      kind: "question",
      itemId: "q1",
      createdAtMs: 2_000,
      state: "complete",
      text: "Which color?",
      choices: {
        requestId: "req_1",
        questions: [
          {
            question: "Which color?",
            header: "Color",
            multiSelect: false,
            options: [{ label: "Blue", description: "" }],
          },
        ],
      },
    };
    const items = [user("u1", 1_000), asked, user("Blue", 3_000), agent("a1", 4_000)];
    expect([...turnEnds(items, false).entries()]).toEqual([
      [3, { turn: "u1", elapsedMs: 3_000, window: { startedAtMs: 1_000 } }],
    ]);
  });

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
