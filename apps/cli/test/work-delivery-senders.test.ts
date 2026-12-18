import { describe, expect, it } from "vitest";

import { deliveredTextDigest } from "../src/room-envelope.js";
import { DeliverySenders } from "../src/work-delivery-senders.js";

/** pli_79b5ffe8: who sent each turn this core made, kept by delivery and bounded. */
describe("the senders of the turns this core made", () => {
  it("keeps the agent and the text's digest, and forgets a sender when Lervo's own words replace it", () => {
    const senders = new DeliverySenders();
    senders.keep("wrk_a_1", "agt_yuna", "words", undefined);
    expect(senders.of("wrk_a_1")).toEqual({
      fromAgentId: "agt_yuna",
      textDigest: deliveredTextDigest("words"),
    });
    senders.keep("wrk_a_1", null, "Lervo's words", undefined);
    expect(senders.of("wrk_a_1")).toBeNull();
    expect(senders.of("wrk_unknown_1")).toBeNull();
  });

  it("keeps the relation of words from another conversation", () => {
    const senders = new DeliverySenders();
    const relation = { kind: "parent" } as unknown as Parameters<DeliverySenders["keep"]>[3];
    senders.keep("wrk_a_1", "agt_yuna", "words", relation);
    expect(senders.of("wrk_a_1")?.relation).toBe(relation);
  });

  it("keeps the latest 256 and forgets the oldest", () => {
    const senders = new DeliverySenders();
    for (let n = 0; n <= 256; n += 1) senders.keep(`wrk_${n}`, "agt_yuna", "words", undefined);
    expect(senders.of("wrk_0")).toBeNull();
    expect(senders.of("wrk_1")?.fromAgentId).toBe("agt_yuna");
    expect(senders.of("wrk_256")?.fromAgentId).toBe("agt_yuna");
  });
});
