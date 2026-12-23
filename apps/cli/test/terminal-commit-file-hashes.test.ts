import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { WorkDeadlineExceededError } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import { commitFileHashes } from "../src/terminal-commit-file-hashes.js";

const CONTENT = "export const alive = true;\n";
/** Far below the time the hanging Git takes, and enough for the Git commands before it. */
const DEADLINE_MS = 1_500;
const HANG_SECONDS = 20;

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A commit of one file, and its hashes read through a Git that runs `action` for `command`. */
async function committedFile(command?: string, action?: string) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-commit-hashes-"));
  roots.push(root);
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args]);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await writeFile(resolve(root, "runtime.ts"), CONTENT);
  git("add", "-A");
  git("commit", "-q", "-m", "start");
  if (command !== undefined) {
    const bin = resolve(root, "bin");
    await mkdir(bin);
    const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    await writeFile(
      resolve(bin, "git"),
      `#!/bin/sh\ncase " $* " in *" ${command} "*) ${action};; esac\nexec ${real} "$@"\n`,
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  }
  return (deadlineAt: number | undefined) =>
    commitFileHashes({ root, commit: "HEAD", paths: ["runtime.ts", "gone.ts"], deadlineAt });
}

describe("the hashes of a commit's files", () => {
  it("gives each file the commit holds the hash of its bytes", async () => {
    const hashes = await committedFile();
    expect(await hashes(undefined)).toEqual({
      "runtime.ts": `sha256:${createHash("sha256").update(CONTENT).digest("hex")}`,
    });
  });

  it.each(["ls-tree", "cat-file"])(
    "stops a %s that hangs at the deadline, and says the time ran out",
    async (command) => {
      const hashes = await committedFile(command, `exec sleep ${HANG_SECONDS}`);
      const startedAt = performance.now();
      await expect(hashes(startedAt + DEADLINE_MS)).rejects.toBeInstanceOf(
        WorkDeadlineExceededError,
      );
      expect(performance.now() - startedAt).toBeLessThan((HANG_SECONDS * 1_000) / 2);
    },
  );

  it.each(["ls-tree", "cat-file"])(
    "says a %s that fails before the deadline failed, not that the time ran out",
    async (command) => {
      const hashes = await committedFile(command, "exit 128");
      await expect(hashes(performance.now() + HANG_SECONDS * 1_000)).rejects.toThrow(
        `git ${command} ended with 128.`,
      );
    },
  );
});
