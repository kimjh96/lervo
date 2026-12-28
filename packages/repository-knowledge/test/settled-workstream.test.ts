import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { withSettledCurrentWorkstream } from "../src/index.js";

describe("a settled current workstream", () => {
  let root: string;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "lervo-settled-workstream-")));
    await mkdir(join(root, ".lervo", "state"), { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("holds the checkout until the operation ends, and frees it after a failure", async () => {
    const ran: string[] = [];
    const inner = async () => {
      ran.push("inner");
    };

    const outer = await withSettledCurrentWorkstream(root, async (state) => {
      expect(state).toBeNull();
      ran.push("outer");
      expect(await withSettledCurrentWorkstream(root, inner)).toBe("unsettled");
    });

    expect(outer).toBe("settled");
    expect(ran).toEqual(["outer"]);
    await expect(
      withSettledCurrentWorkstream(root, () => Promise.reject(new Error("not recorded"))),
    ).rejects.toThrow("not recorded");
    expect(await withSettledCurrentWorkstream(root, inner)).toBe("settled");
    expect(ran).toEqual(["outer", "inner"]);
  });
});
