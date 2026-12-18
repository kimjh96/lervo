import { describe, expect, it } from "vitest";

import { UnjudgedEnds } from "../src/work-session-ends.js";

describe("the ends of a session that wait to be judged", () => {
  it("holds a session while any of its ends waits, and frees it once each began", () => {
    const ends = new UnjudgedEnds();
    const first = ends.taken("juno");
    const second = ends.taken("juno");
    expect(ends.judging("juno")).toBe(true);
    expect(ends.judging("orin")).toBe(false);
    first();
    // An answer told twice that its judgment began still counts once: the second end waits.
    first();
    expect(ends.judging("juno")).toBe(true);
    second();
    expect(ends.judging("juno")).toBe(false);
  });
});
