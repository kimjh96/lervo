import { describe, expect, it } from "vitest";

import { raiseRepositories } from "../src/work-raise.js";

describe("repositories whose records are not active when the core starts (ADR-0700)", () => {
  it("are raised by the core, one after another", async () => {
    const raised: string[] = [];
    const left = await raiseRepositories(["/a", "/b"], async (root) => {
      raised.push(root);
      return root === "/a" ? { status: "current" } : { status: "activated", backup: {} as never };
    });
    expect(raised).toEqual(["/a", "/b"]);
    expect(left).toEqual([]);
  });

  it("are named with the reason when that is not possible, and stop no other", async () => {
    const left = await raiseRepositories(["/held", "/broken", "/fine"], async (root) => {
      if (root === "/held") return { status: "held", code: "terminal_hook_reader_stale" };
      if (root === "/broken") throw Object.assign(new Error("gone"), { code: "ENOENT" });
      return { status: "current" };
    });
    expect(left).toEqual([
      { root: "/held", code: "terminal_hook_reader_stale" },
      { root: "/broken", code: "ENOENT" },
    ]);
  });
});
