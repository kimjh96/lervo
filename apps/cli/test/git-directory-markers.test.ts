// ADR-0795: a reader releasing its claim leaves the lines still to be read in a claim of their own,
// placed with the newest claim it read, so every claim another reader made after it reads later;
// and when that claim cannot be written, it removes nothing and fails, so every line is read again.
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

const renaming = vi.hoisted(() => ({ fails: false }));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: (from: string, to: string) =>
      renaming.fails
        ? Promise.reject(Object.assign(new Error("rename refused"), { code: "EACCES" }))
        : actual.rename(from, to),
  };
});

const { claimMarkerFiles, releaseClaimedFiles } = await import("../src/git-directory-markers.js");

const directories: string[] = [];
afterEach(async () => {
  renaming.fails = false;
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function markers(files: Record<string, string>) {
  const directory = await mkdtemp(join(tmpdir(), "lervo-markers-"));
  directories.push(directory);
  for (const [name, content] of Object.entries(files))
    await writeFile(join(directory, name), content);
  return directory;
}

const hex = (digit: string) => digit.repeat(16);

describe("releasing a claimed marker (ADR-0795)", () => {
  it("leaves the kept lines at the newest place it claimed, before a later reader's claim", async () => {
    const directory = await markers({
      [`pushed.1765195200000.9.${hex("a")}`]: "one\n",
      [`pushed.1765195200005.9.${hex("b")}`]: "two\n",
    });
    const claimed = await claimMarkerFiles(directory, "pushed");
    // Another reader claimed a marker after this one read, and has not released it yet.
    await writeFile(join(directory, `pushed.1765195200006.7.${hex("c")}`), "three\n");
    await releaseClaimedFiles(directory, "pushed", claimed, ["two"]);
    expect((await readdir(directory)).sort()).toEqual([
      expect.stringMatching(/^pushed\.1765195200005\.\d+\.[a-f0-9]{16}$/u),
      `pushed.1765195200006.7.${hex("c")}`,
    ]);
  });

  it("removes no claimed file and fails when the kept lines cannot be put in place", async () => {
    const claimedName = `pushed.1765195200000.9.${hex("a")}`;
    const directory = await markers({ [claimedName]: "one\n" });
    const claimed = await claimMarkerFiles(directory, "pushed");
    renaming.fails = true;
    await expect(releaseClaimedFiles(directory, "pushed", claimed, ["one"])).rejects.toThrow(
      "rename refused",
    );
    // Nothing half-written stays, and the claim is read again by the next end.
    expect(await readdir(directory)).toEqual([claimedName]);
  });
});
