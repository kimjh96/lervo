import { execFile } from "node:child_process";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { changedCheckoutPaths, pathsWrittenSince } from "../src/checkout-changed-files.js";

const execute = promisify(execFile);
let root = "";
const git = (...args: string[]) =>
  execute("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args]);
const put = (name: string, text: string) => writeFile(resolve(root, name), text);

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-changed-files-"));
  await git("init", "-q", "-b", "main");
  await put(".gitignore", "ignored.txt\n");
  await put("a.ts", "a\n");
  await put("gone.ts", "gone\n");
  await git("add", ".");
  await git("commit", "-q", "-m", "first");
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("the files a checkout shows as changed (ADR-0886)", () => {
  it("names changed, new, and deleted files, and never an ignored one", async () => {
    expect(await changedCheckoutPaths(root)).toEqual([]);
    await put("a.ts", "b\n");
    await put("new file.ts", "n\n");
    await put("ignored.txt", "i\n");
    await rm(resolve(root, "gone.ts"));
    expect((await changedCheckoutPaths(root))?.sort()).toEqual(["a.ts", "gone.ts", "new file.ts"]);
  });

  it("is null, never empty, when Git cannot say", async () => {
    await rm(resolve(root, ".git"), { recursive: true });
    expect(await changedCheckoutPaths(root)).toBeNull();
  });

  it("leaves out what a waiting merge brought as the merged branch has it", async () => {
    await git("checkout", "-q", "-b", "side");
    await put("side.ts", "side\n");
    await put("both.ts", "side\n");
    await git("add", ".");
    await git("commit", "-q", "-m", "side");
    await git("checkout", "-q", "main");
    await put("a.ts", "main\n");
    await git("commit", "-q", "-a", "-m", "main");
    await git("merge", "-q", "--no-commit", "--no-ff", "side");
    await put("both.ts", "edited here\n");
    await put("mine.ts", "mine\n");
    expect((await changedCheckoutPaths(root))?.sort()).toEqual(["both.ts", "mine.ts"]);
  });

  it("keeps the files written since a time, and leaves out older and deleted ones", async () => {
    await put("old.ts", "o\n");
    await utimes(resolve(root, "old.ts"), new Date(1_000), new Date(1_000));
    await put("fresh.ts", "f\n");
    await utimes(resolve(root, "fresh.ts"), new Date(9_000), new Date(9_000));
    expect(
      await pathsWrittenSince(root, ["old.ts", "fresh.ts", "missing.ts"], new Date(9_000)),
    ).toEqual(["fresh.ts"]);
  });
});
