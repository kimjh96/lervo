import { describe, expect, it } from "vitest";

import { cardAfterReply } from "../src/features/conversation/model/reply-card";

describe("the reply card after a reply's answer", () => {
  it("empties a card that kept the reply once it was sent, and leaves it if the person changed it", () => {
    expect(cardAfterReply("go on", "go on", true, "sent")).toBe("");
    expect(cardAfterReply("go on", "go on, and test", true, "sent")).toBeNull();
    // A card that let the reply go keeps what was typed since.
    expect(cardAfterReply("go on", "next", false, "sent")).toBeNull();
  });

  it("gives a reply that did not go back without overwriting what was typed since", () => {
    expect(cardAfterReply("go on", "", false, "failed")).toBe("go on");
    expect(cardAfterReply("go on", "and this", false, "failed")).toBe("go on\n\nand this");
    // It never left the card.
    expect(cardAfterReply("go on", "go on", true, "failed")).toBeNull();
    expect(cardAfterReply("go on", "go on, and test", true, "failed")).toBe(
      "go on\n\ngo on, and test",
    );
  });
});
