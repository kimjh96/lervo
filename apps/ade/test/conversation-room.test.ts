import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import {
  type MemberItems,
  recordedSender,
  roomView,
} from "../src/features/conversation/model/room";
import { applyDelta } from "../src/features/conversation/model/window";
import { FULL_LIST_PX, rowEstimate } from "../src/features/conversation/view/row-estimate";

function item(itemId: string, at: number, content: Partial<ConversationItem>): ConversationItem {
  return { itemId, createdAtMs: at, state: "complete", ...content } as ConversationItem;
}

const owner = (id: string, at: number, text: string) =>
  item(id, at, { kind: "user_message", text });
const said = (id: string, at: number, text: string) =>
  item(id, at, { kind: "agent_message", text });

describe("a conversation of several agents' sessions", () => {
  it("interleaves the sessions by time, names each speaker change, and drops repeats", () => {
    const lead = {
      items: [
        owner("i1", 1000, "Implement retries."),
        said("i2", 2000, "@Arin is Retry-After in seconds?"),
        item("i3", 9000, { kind: "peer_message", from: "Arin", text: "Seconds." }),
        said("i4", 9500, "Implemented."),
      ],
      hasEarlier: false,
      hasLater: false,
    };
    const arin = {
      agentId: "agt_arin",
      sessionId: "ses_arin",
      window: {
        items: [
          item("i1", 3000, { kind: "peer_message", from: "Ciel", text: "@Arin is it?" }),
          said("i2", 4000, "Seconds."),
        ],
        hasEarlier: false,
        hasLater: false,
      },
    };
    const view = roomView(lead, "agt_ciel", [arin]);
    expect(view.window.items.map((entry) => entry.itemId)).toEqual([
      "i1",
      "i2",
      "ses_arin:i2",
      "i4",
    ]);
    expect([...view.changes]).toEqual(["i2", "ses_arin:i2", "i4"]);
    expect(view.speakers.get("ses_arin:i2")).toBe("agt_arin");
  });

  it("keeps a peer message that crossed from another conversation, and hides a delivery", () => {
    const crossed = item("i2", 2000, {
      kind: "peer_message",
      from: "Yuna",
      text: "Ship the footer fix.",
      origin: { workspaceId: "wsp_room" },
    });
    const lead = {
      items: [owner("i1", 1000, "@Arin look"), crossed],
      hasEarlier: false,
      hasLater: false,
    };
    const arin = {
      agentId: "agt_arin",
      sessionId: "ses_arin",
      window: {
        items: [
          item("i1", 1500, { kind: "peer_message", from: "Ciel", text: "@Arin look" }),
          item("i2", 3000, {
            kind: "peer_message",
            from: "Ciel",
            text: "Done in the parent.",
            origin: { workspaceId: "wsp_parent", relation: "parent" },
          }),
        ],
        hasEarlier: false,
        hasLater: false,
      },
    };
    const view = roomView(lead, "agt_ciel", [arin]);
    expect(view.window.items.map((entry) => entry.itemId)).toEqual(["i1", "i2", "ses_arin:i2"]);
    // It opens its sender's line, whose marker says where it came from.
    expect(view.changes.has("i2")).toBe(true);
  });

  it("names the agent again after a message from another conversation lands among its items", () => {
    // Mira works in the lead's room; a message Eren sent from another conversation lands between
    // her tools, and her next item names her again, so the message never reads as hers.
    const lead = {
      items: [
        owner("i1", 1000, "@Mira look"),
        item("i2", 4000, {
          kind: "peer_message",
          from: "Eren",
          text: "**CI:** green.",
          origin: { workspaceId: "wsp_sub" },
        }),
      ],
      hasEarlier: false,
      hasLater: false,
    };
    const mira = {
      agentId: "agt_mira",
      sessionId: "ses_mira",
      window: {
        items: [
          owner("i1", 1100, "@Mira look"),
          item("i2", 3000, {
            kind: "tool_activity",
            tool: { name: "Read", status: "succeeded", calls: 1 },
          }),
          item("i3", 5000, {
            kind: "tool_activity",
            tool: { name: "Read", status: "succeeded", calls: 1 },
          }),
        ],
        hasEarlier: false,
        hasLater: false,
      },
    };
    const view = roomView(lead, "agt_yuna", [mira]);
    expect(view.window.items.map((entry) => entry.itemId)).toEqual([
      "i1",
      "ses_mira:i2",
      "i2",
      "ses_mira:i3",
    ]);
    expect(view.changes.has("ses_mira:i2")).toBe(true);
    expect(view.changes.has("ses_mira:i3")).toBe(true);
  });

  it("shows the owner's turn to several agents once, and a one-agent conversation unchanged", () => {
    const lead = {
      items: [owner("i1", 1000, "@Ciel @Arin look")],
      hasEarlier: false,
      hasLater: false,
    };
    const arin = {
      agentId: "agt_arin",
      sessionId: "ses_arin",
      window: {
        items: [owner("i1", 1200, "@Ciel @Arin look")],
        hasEarlier: false,
        hasLater: false,
      },
    };
    expect(roomView(lead, "agt_ciel", [arin]).window.items).toHaveLength(1);
    const alone = roomView(lead, "agt_ciel", []);
    expect(alone.window).toBe(lead);
    expect(alone.changes.size).toBe(0);
  });

  it("shows a first turn once when the mentioned agents joined tens of seconds apart", () => {
    // The five sessions of one conversation received its first turn 0, 14.7, 15.5, 41.3, and
    // 46 s after the lead's.
    const text = "@Noel @Eren @Sena @Orin split the plans";
    const lead = { items: [owner("i1", 0, text)], hasEarlier: false, hasLater: false };
    const members = [14_700, 15_500, 41_300, 46_000].map((at, index) => ({
      agentId: `agt_${index}`,
      sessionId: `ses_${index}`,
      window: { items: [owner("i1", at, text)], hasEarlier: false, hasLater: false },
    }));
    expect(roomView(lead, "agt_lead", members).window.items).toHaveLength(1);
  });

  it("keeps the owner's repeat to the same agent, and the same words much later", () => {
    const lead = {
      items: [owner("i1", 0, "again"), owner("i2", 2000, "again")],
      hasEarlier: false,
      hasLater: false,
    };
    const later = {
      agentId: "agt_arin",
      sessionId: "ses_arin",
      window: { items: [owner("i1", 300_000, "again")], hasEarlier: false, hasLater: false },
    };
    expect(roomView(lead, "agt_ciel", [later]).window.items).toHaveLength(3);
  });

  it("keeps a member's older items out until the lead's window reaches them", () => {
    const lead = { items: [said("i9", 5000, "later")], hasEarlier: true, hasLater: false };
    const arin = {
      agentId: "agt_arin",
      sessionId: "ses_arin",
      window: {
        items: [said("i1", 1000, "early"), said("i2", 6000, "late")],
        hasEarlier: false,
        hasLater: false,
      },
    };
    expect(roomView(lead, "agt_ciel", [arin]).window.items.map((entry) => entry.itemId)).toEqual([
      "i9",
      "ses_arin:i2",
    ]);
  });

  it("gives every message from another conversation its sender's speaker line with its marker", () => {
    // The sender as the core would record it; the test keys it by name only to build the items.
    const senderOf = (peer: { from: string }) =>
      ({ Noel: "agt_noel", Yuna: "agt_yuna" })[peer.from as "Noel" | "Yuna"];
    const crossed = (id: string, at: number, from: string, text: string) =>
      item(id, at, { kind: "peer_message", from, text, origin: { workspaceId: "wsp_parent" } });
    const window = (items: ConversationItem[]) => ({ items, hasEarlier: false, hasLater: false });
    // Alone, the lead's own message from the parent still opens its line, so its origin marker
    // shows, and the lead's next item is named again (pli_2d319229).
    const alone = roomView(
      window([
        owner("u1", 1000, "Status?"),
        said("a1", 2000, "Moved the rules."),
        crossed("p1", 3000, "Noel", "It ships in 0.87.0."),
        said("a2", 4000, "Orin reviews next."),
      ]),
      "agt_noel",
      [],
      senderOf,
    );
    expect([...alone.changes]).toEqual(["p1", "a2"]);
    expect(alone.speakers.get("p1")).toBe("agt_noel");
    // Another agent's message names its sender, and the lead's next item names the lead again.
    const other = roomView(
      window([
        said("a1", 1000, "Done."),
        crossed("p1", 2000, "Yuna", "Ship it."),
        said("a2", 3000, "Shipping."),
      ]),
      "agt_noel",
      [],
      senderOf,
    );
    expect([...other.changes]).toEqual(["p1", "a2"]);
    expect(other.speakers.get("p1")).toBe("agt_yuna");
    // A sender the core did not record opens a line by the name its session gave, and the lead
    // is named after it.
    const unknown = roomView(
      window([
        said("a1", 1000, "Done."),
        crossed("p1", 2000, "Kai", "Hi."),
        said("a2", 3000, "Hi."),
      ]),
      "agt_noel",
      [],
      senderOf,
    );
    expect([...unknown.changes]).toEqual(["p1", "a2"]);
    expect(unknown.speakers.has("p1")).toBe(false);
  });

  it("takes a peer message's sender from the core's delivery record by default", () => {
    const peer = item("p1", 2000, {
      kind: "peer_message",
      from: "lervo-b9",
      text: "Seconds.",
      fromAgentId: "agt_arin",
    });
    const view = roomView(
      { items: [said("a1", 1000, "Asked."), peer], hasEarlier: false, hasLater: false },
      "agt_ciel",
      [],
    );
    expect(view.speakers.get("p1")).toBe("agt_arin");
    expect([...view.changes]).toEqual(["p1"]);
  });

  it("names one item held by two sessions for each of them, with the items an earlier view kept", () => {
    const shared = said("i1", 2000, "Read it.");
    const window = { items: [shared], hasEarlier: false, hasLater: false };
    const lead = { items: [said("i1", 1000, "Asked.")], hasEarlier: false, hasLater: false };
    const known: MemberItems = new WeakMap();
    const ids = (sessionId: string) =>
      roomView(
        lead,
        "agt_lead",
        [{ agentId: "agt_arin", sessionId, window }],
        recordedSender,
        known,
      ).window.items.map((entry) => entry.itemId);
    expect(ids("ses_one")).toEqual(["i1", "ses_one:i1"]);
    expect(ids("ses_two")).toEqual(["i1", "ses_two:i1"]);
  });

  it("keeps a member's items that did not change, so a streamed word wraps only its own row", () => {
    const window = (...items: ConversationItem[]) => ({
      items,
      hasEarlier: false,
      hasLater: false,
    });
    const lead = window(said("i1", 1000, "Asked."), said("i2", 9000, "Growing"));
    const lane = (agent: string) => ({
      agentId: `agt_${agent}`,
      sessionId: `ses_${agent}`,
      window: window(said("i1", 2000, `${agent} read it.`), said("i2", 3000, `${agent} grows`)),
    });
    const [arin, bora] = [lane("arin"), lane("bora")];
    const known: MemberItems = new WeakMap();
    const wrapped: string[] = [];
    const estimate = rowEstimate((text) => {
      wrapped.push(text);
      return text.length;
    });
    const rows = (...view: Parameters<typeof roomView>) => {
      const { items } = roomView(...view).window;
      wrapped.length = 0;
      items.forEach((_, index) => estimate(items, index, new Set(), FULL_LIST_PX));
      return items;
    };
    const before = rows(lead, "agt_lead", [arin, bora], recordedSender, known);
    expect(wrapped.join(" ")).toContain("bora");

    // The lead's reply grows: no member's row is worked out again.
    const grown = applyDelta(lead, "i2", " more");
    const after = rows(grown, "agt_lead", [arin, bora], recordedSender, known);
    expect(after.slice(0, -1).every((entry, at) => entry === before[at])).toBe(true);
    expect(wrapped.join("")).not.toMatch(/arin|bora|Asked/u);

    // A member's reply grows: its row alone is new, with its new words.
    const more = { ...arin, window: applyDelta(arin.window, "i2", " more") };
    const last = rows(grown, "agt_lead", [more, bora], recordedSender, known);
    expect(last.filter((entry, at) => entry !== after[at])).toEqual([
      said("ses_arin:i2", 3000, "arin grows more"),
    ]);
    expect(wrapped.join("")).not.toContain("bora");
  });
});
