import { describe, expect, it } from "vitest";
import { closeAfterFailedOpen } from "../src/deployment-failed-open.js";

describe("closeAfterFailedOpen", () => {
  it("closes what was opened in order, one after another, and skips what never opened", async () => {
    const steps: string[] = [];
    const failures = await closeAfterFailedOpen([
      {
        close: async () => {
          steps.push("first began");
          await Promise.resolve();
          steps.push("first closed");
        },
      },
      null,
      undefined,
      { close: () => steps.push("second closed") },
    ]);
    expect(steps).toEqual(["first began", "first closed", "second closed"]);
    expect(failures).toEqual([]);
  });

  it("keeps closing after a failed close and returns every failure", async () => {
    const rejected = new Error("rejected");
    const thrown = new Error("thrown");
    let last = false;
    const failures = await closeAfterFailedOpen([
      { close: () => Promise.reject(rejected) },
      {
        close: () => {
          throw thrown;
        },
      },
      { close: () => (last = true) },
    ]);
    expect(failures).toEqual([rejected, thrown]);
    expect(last).toBe(true);
  });
});
