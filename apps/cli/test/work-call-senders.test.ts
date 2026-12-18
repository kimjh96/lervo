import { describe, expect, it } from "vitest";

import { deliveredTextDigest } from "../src/room-envelope.js";
import { WorkCallSenders } from "../src/work-call-senders.js";

describe("who sent the words of each turn this process made (pli_79b5ffe8)", () => {
  it("names the sender with the digest of the text it was made with, and its relation", () => {
    const senders = new WorkCallSenders();
    senders.keep("wrk_1", "agt_juno", "work", undefined);
    expect(senders.of("wrk_1")).toEqual({
      fromAgentId: "agt_juno",
      textDigest: deliveredTextDigest("work"),
    });
    const relation = { kind: "parent" } as never;
    senders.keep("wrk_2", "agt_orin", "more", relation);
    expect(senders.of("wrk_2")).toEqual({
      fromAgentId: "agt_orin",
      textDigest: deliveredTextDigest("more"),
      relation,
    });
    expect(senders.of("wrk_3")).toBeNull();
  });

  it("forgets the sender when the turn is made again with Lervo's own words", () => {
    const senders = new WorkCallSenders();
    senders.keep("wrk_1", "agt_juno", "work", undefined);
    senders.keep("wrk_1", null, "work", undefined);
    expect(senders.of("wrk_1")).toBeNull();
  });

  it("keeps the latest 256 and drops the oldest past them", () => {
    const senders = new WorkCallSenders();
    for (let n = 0; n <= 256; n += 1) senders.keep(`wrk_${n}`, "agt_juno", "work", undefined);
    expect(senders.of("wrk_0")).toBeNull();
    expect(senders.of("wrk_1")).not.toBeNull();
    expect(senders.of("wrk_256")).not.toBeNull();
    // A turn made again counts as the newest.
    senders.keep("wrk_1", "agt_juno", "work", undefined);
    senders.keep("wrk_257", "agt_juno", "work", undefined);
    expect(senders.of("wrk_1")).not.toBeNull();
    expect(senders.of("wrk_2")).toBeNull();
  });
});
