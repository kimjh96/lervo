// ADR-0981: a linked worktree Git did not answer for is a failure, never a checkout without a
// conversation; a directory of no project, a main checkout, and a removed worktree have none.
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, resolve } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { claimCheckoutRoots } from "../src/claim-checkout-roots.js";
import { git } from "./conversation-claim-fixture.js";

let base: string;
let main: string;
let worktree: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-claim-roots-")));
  main = resolve(base, "main");
  worktree = resolve(base, "worktree");
  await mkdir(resolve(main, ".lervo"), { recursive: true });
  await git(main, "init", "--initial-branch", "main");
  await git(main, "config", "user.email", "lervo-test@example.invalid");
  await git(main, "config", "user.name", "Lervo Test");
  await writeFile(resolve(main, ".lervo/project.yaml"), "schemaVersion: 1\n");
  await git(main, "add", "-A");
  await git(main, "commit", "-m", "base");
  await git(main, "worktree", "add", worktree);
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", resolve(base, "state"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(base, { recursive: true, force: true });
});

async function breakGit(): Promise<void> {
  const bin = resolve(base, "bin");
  await mkdir(bin);
  await writeFile(resolve(bin, "git"), "#!/bin/sh\nexit 1\n");
  await chmod(resolve(bin, "git"), 0o755);
  vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH ?? ""}`);
}

it("fails for a linked worktree Git did not answer for, from any subdirectory", async () => {
  await mkdir(resolve(worktree, "src"));
  await breakGit();
  await expect(claimCheckoutRoots(resolve(worktree, "src"))).rejects.toMatchObject({
    code: "coordination_git_unanswered",
  });
});

it("finds no conversation where there is none to find, with Git failing or not", async () => {
  expect(await claimCheckoutRoots(base)).toBeNull();
  await breakGit();
  expect((await claimCheckoutRoots(main))?.reason).toBe("checkout");
  await rm(resolve(main, ".git/worktrees"), { recursive: true });
  expect((await claimCheckoutRoots(worktree))?.reason).toBe("checkout");
});
