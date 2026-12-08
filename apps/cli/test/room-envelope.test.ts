import { describe, expect, it } from "vitest";

import {
  isDeliveredTurn,
  LEGACY_PAUSED_SUMMARY,
  lervoEnvelope,
  readEnvelope,
} from "../src/room-envelope.js";

const MARK = "[Lervo room]";

describe("a turn Lervo writes into a session", () => {
  it("reads back as Lervo's word, and never as the owner's", () => {
    const text = lervoEnvelope("Coordination", "Your uncommitted work waits.\n");
    expect(readEnvelope(text)).toEqual({ from: "Lervo", message: "Your uncommitted work waits." });
    expect(isDeliveredTurn(text)).toBe(true);
    expect(isDeliveredTurn(LEGACY_PAUSED_SUMMARY)).toBe(true);
  });

  it("reads turns from before work records, with where they came from but never a relation", () => {
    const text = [
      `${MARK} From Ciel (Developer):\nUse the second option.`,
      `${MARK} Sent 2026-12-02 02:52:55Z.`,
      `${MARK} This work comes from your parent conversation "Planning". Do it here.`,
      `${MARK} Sent from conversation wsp_other.`,
    ].join("\n\n");
    expect(readEnvelope(text)).toEqual({
      from: "Ciel",
      message: "Use the second option.",
      // The relation comes from the conversations' links, never from a guide line (ADR-0763).
      origin: { workspaceId: "wsp_other" },
    });
    expect(readEnvelope(`${MARK} Answer from Arin (Researcher):\nSeconds.`)).toEqual({
      from: "Arin",
      message: "Seconds.",
    });
  });

  it("reads nothing from the owner's own text", () => {
    expect(readEnvelope(`${MARK} From nobody\nhi`)).toBeNull();
    expect(readEnvelope("Please fix the build.")).toBeNull();
    expect(isDeliveredTurn("Please fix the build.")).toBe(false);
  });
});
