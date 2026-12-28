import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { sha256, undoPlannedWrites } from "../src/index.js";
import { withSavesFound } from "../src/planned-write-undo.js";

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

it("names a save apart from a path it could not read", async () => {
  await writeFile(resolve(root, "saved.md"), "a person's save\n");
  // No file can stand under a file, so looking there fails with another reason than "missing".
  const message = async (paths: readonly string[]) => {
    const error = new Error("Stopped.");
    await withSavesFound(error, root, new Map(paths.map((path) => [path, sha256("before\n")])));
    return error.message;
  };
  expect(await message(["missing.md"])).toBe("Stopped.");
  const [saved, unread] = [await message(["saved.md"]), await message(["saved.md/unread.md"])];
  expect(saved).toContain("saved.md");
  expect(unread).toContain("saved.md/unread.md");
  expect(unread.replace("saved.md/unread.md", "saved.md")).not.toBe(saved);
});
