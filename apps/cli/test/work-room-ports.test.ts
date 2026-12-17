import { describe, expect, it } from "vitest";

import { newWorkItemId } from "../src/work-room-ports.js";

describe("what a turn needs besides (ADR-0700)", () => {
  it("makes a new record's ID", () => {
    expect(newWorkItemId()).toMatch(/^pli_[a-f0-9]{24}$/u);
    expect(newWorkItemId()).not.toBe(newWorkItemId());
  });
});
