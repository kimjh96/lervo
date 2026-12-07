import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { shownItem } from "../src/features/conversation/model/delivered";
import { applyAppended, applyPage, emptyWindow } from "../src/features/conversation/model/window";

const said = (itemId: string, text: string): ConversationItem => ({
  kind: "user_message",
  itemId,
  createdAtMs: 1000,
  state: "complete",
  text,
});

// The text the core delivers (`envelopeText`): the sender's line, the message, what came before,
// and the guide.
const answer = [
  "[Lervo room] Answer from Iris (Drawing Understanding Engineer):",
  "The legend parser is done.",
  "",
  "Two cases remain.",
  "",
  "[Lervo room] Earlier in this conversation:",
  "- Lumi: @Iris how far is the legend parser?",
  "",
  "[Lervo room] Continue your work with this answer.",
].join("\n");

describe("a delivered turn that arrives as a user message", () => {
  it("shows as its sender's message, without the recalled conversation or the guide", () => {
    expect(shownItem(said("i1", answer))).toEqual({
      kind: "peer_message",
      itemId: "i1",
      createdAtMs: 1000,
      state: "complete",
      from: "Iris",
      text: "The legend parser is done.\n\nTwo cases remain.",
    });
    const mention = "[Lervo room] From Yuna (Product Owner):\n@Eren look at this.";
    expect(shownItem(said("i2", mention))).toMatchObject({
      kind: "peer_message",
      from: "Yuna",
      text: "@Eren look at this.",
    });
  });

  it("keeps the conversation a turn crossed from, from Lervo's last two closing lines only", () => {
    const work = (closing: string[]) =>
      [
        "[Lervo room] From Yuna (Product Owner):",
        "Ship the footer fix.",
        "",
        "[Lervo room] Sent from conversation wsp_quoted.",
        ...closing.flatMap((line) => ["", `[Lervo room] ${line}`]),
      ].join("\n");
    expect(shownItem(said("i1", work(["Sent from conversation wsp_room."])))).toMatchObject({
      kind: "peer_message",
      from: "Yuna",
      text: "Ship the footer fix.",
      origin: { workspaceId: "wsp_room" },
    });
    const parent = work([
      "This work comes from your parent conversation Rebuild plan.",
      "Sent from conversation wsp_parent.",
    ]);
    // A guide line names no relation: only the core reads it from the conversations' links (ADR-0763).
    expect(shownItem(said("i2", parent))).toMatchObject({ origin: { workspaceId: "wsp_parent" } });
    expect(shownItem(said("i2", parent))).not.toHaveProperty("origin.relation");
    // A source line that is not the last closing line names nothing.
    const inside = shownItem(said("i3", work(["Continue your work with this answer."])));
    expect(inside).toMatchObject({ kind: "peer_message" });
    expect(inside).not.toHaveProperty("origin");
  });

  it("leaves the owner's own messages as they are", () => {
    for (const text of [
      "[Lervo room] From Yuna (Product Owner):",
      "Quoting it: [Lervo room] From Yuna (Product Owner):\nhi",
      "[Lervo room] Agents paused after reaching the exchange budget.\nSummarize it.",
      "[Lervo room] From Yuna (Product Owner):\n\n[Lervo room] Continue your work with this answer.",
      "Fix the retries.",
    ])
      expect(shownItem(said("i3", text))).toEqual(said("i3", text));
  });

  it("shows as the sender's message in pages and in appended items", () => {
    const page = applyPage(
      emptyWindow,
      { items: [said("i1", answer)], hasEarlier: false, hasLater: false },
      "latest",
    );
    expect(page.items[0]?.kind).toBe("peer_message");
    const appended = applyAppended(page, [said("i2", answer)]);
    expect(appended.items.map((item) => item.kind)).toEqual(["peer_message", "peer_message"]);
  });
});
