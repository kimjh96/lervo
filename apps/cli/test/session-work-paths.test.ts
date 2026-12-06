import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { porcelainPaths, sessionWorkPaths } from "../src/session-work-paths.js";

const execute = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("the files a session's work touches (ADR-0726 decision 2)", () => {
  it("reads a renamed file's new path and skips its source, in the index or the work tree", () => {
    expect(porcelainPaths(" R new.txt\0old.txt\0")).toEqual(["new.txt"]);
    expect(porcelainPaths("R  new.txt\0old.txt\0")).toEqual(["new.txt"]);
    expect(porcelainPaths("RM new.txt\0old.txt\0 C copy.txt\0source.txt\0")).toEqual([
      "new.txt",
      "copy.txt",
    ]);
    expect(porcelainPaths("R  new name.ts\0old.ts\0?? a/b.ts\0 M c.ts\0")).toEqual([
      "new name.ts",
      "a/b.ts",
      "c.ts",
    ]);
  });

  it("lists each file in a new directory and keeps names with spaces and Korean as they are (Bora, #1241)", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-work-paths-"));
    roots.push(root);
    const git = (...args: string[]) =>
      execute("git", [
        "-C",
        root,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@lervo.invalid",
        ...args,
      ]);
    await git("init", "-q", "-b", "main");
    await writeFile(resolve(root, "README.md"), "x\n");
    await git("add", ".");
    await git("commit", "-q", "-m", "fixture");
    await mkdir(resolve(root, "fresh/deep"), { recursive: true });
    await writeFile(resolve(root, "fresh/deep/new file.ts"), "x\n");
    await writeFile(resolve(root, "기억 노트.md"), "x\n");
    expect((await sessionWorkPaths(root)).sort()).toEqual(
      ["fresh/deep/new file.ts", "기억 노트.md"].sort(),
    );
  });
});
