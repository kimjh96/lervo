import { describe, expect, it } from "vitest";

import { envelopeText, readEnvelope } from "../src/room-envelope.js";

describe("the turn a mention delivers", () => {
  it("names the sender, recalls recent turns within the bound, and reads back as the sender's", () => {
    const recent = Array.from({ length: 12 }, (_, index) => ({
      speaker: index % 2 === 0 ? "Owner" : "Ciel",
      text: `turn ${index}\nwith a second line`,
    }));
    const text = envelopeText({
      from: "Ciel",
      role: "Developer",
      message: "@Arin is Retry-After in seconds?",
      recent,
      reason: "mention",
    });
    expect(
      text.startsWith("[Lervo room] From Ciel (Developer):\n@Arin is Retry-After in seconds?"),
    ).toBe(true);
    expect(text).toContain("- Ciel: turn 11 with a second line");
    expect(text).not.toContain("turn 3");
    expect(text).toContain("your answer returns to Ciel");
    expect(readEnvelope(text)).toEqual({
      from: "Ciel",
      message: "@Arin is Retry-After in seconds?",
    });
  });

  it("says when it was sent, and reads back without that line", () => {
    const envelope = {
      from: "Ciel",
      role: "Developer",
      message: "Use the second option.",
      sentAtMs: Date.parse("2026-12-02T02:52:55.000Z"),
      recent: [{ speaker: "Owner", text: "Which one?" }],
      source: "wsp_other",
    };
    const text = envelopeText({
      ...envelope,
      reason: "sent_own",
      fromConversation: { title: "Planning", relation: "parent" },
    });
    expect(text).toContain(
      "Use the second option.\n\n[Lervo room] Sent 2026-12-02 02:52:55Z. If you already read a newer message from Ciel, the newer one holds where they conflict.\n\n[Lervo room] Earlier in this conversation:",
    );
    // Every reader still finds the sender, the words alone, and where a crossing came from.
    expect(readEnvelope(text)).toEqual({
      from: "Ciel",
      message: "Use the second option.",
      origin: { workspaceId: "wsp_other", relation: "parent" },
    });
    expect(readEnvelope(envelopeText({ ...envelope, recent: [], reason: "report" }))).toMatchObject(
      { message: "Use the second option.", origin: { workspaceId: "wsp_other" } },
    );
  });

  it("still delivers a message whose saved send time is no time", () => {
    const text = envelopeText({
      from: "Ciel",
      role: "Developer",
      message: "Go on.",
      sentAtMs: Date.parse("not a time"),
      recent: [],
      reason: "sent",
    });
    expect(text).not.toContain("[Lervo room] Sent 2");
    expect(readEnvelope(text)).toEqual({ from: "Ciel", message: "Go on." });
  });

  it("marks an answer as one, and reads nothing from the owner's own text", () => {
    const text = envelopeText({
      from: "Arin",
      role: "Researcher",
      message: "Seconds, but the sandbox omits it.",
      recent: [],
      reason: "answer",
    });
    expect(readEnvelope(text)).toEqual({
      from: "Arin",
      message: "Seconds, but the sandbox omits it.",
    });
    expect(readEnvelope("[Lervo room] From nobody\nhi")).toBeNull();
    expect(readEnvelope("Please fix the build.")).toBeNull();
  });
});
