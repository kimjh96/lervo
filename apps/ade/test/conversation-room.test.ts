import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { roomView } from "../src/features/conversation/model/room";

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
    // It names its own sender and conversation, so no speaker line precedes it.
    expect(view.changes.has("i2")).toBe(false);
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
});
