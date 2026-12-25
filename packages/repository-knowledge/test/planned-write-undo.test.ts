import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { sha256, undoPlannedWrites } from "../src/index.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-planned-undo-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

it("leaves the written file in its place when the copy to put back cannot be written", async () => {
  const page = resolve(root, "page.md");
  await writeFile(page, "after\n");
  // A link target longer than any path the system accepts fails as a full disk would.
  const before = { kind: "link", target: "x".repeat(100_000) } as const;
  await expect(
    undoPlannedWrites(root, [{ path: "page.md", written: sha256("after\n"), before }]),
  ).rejects.toMatchObject({ code: "ENAMETOOLONG" });
  expect(await readFile(page, "utf8")).toBe("after\n");
});
