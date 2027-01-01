import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { captureRepositorySnapshot } from "@lervo/orchestrator";
import type { VerificationSuite } from "@lervo/schemas";
import { afterEach, expect, it } from "vitest";

import { prepareRunVerification } from "../src/run-verification.js";

let base: string;
afterEach(() => rm(base, { recursive: true, force: true }));

/** Runs a suite of this one script in a linked worktree, after `between` once a run was captured. */
async function verify(script: string, between = (_worktree: string) => Promise.resolve()) {
  base = await mkdtemp(resolve(tmpdir(), "lervo-run-verification-"));
  const repository = resolve(base, "repository");
  const worktree = resolve(base, "linked");
  await mkdir(repository);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.invalid", ...args], {
      cwd: repository,
    });
  git("init", "-q");
  await writeFile(resolve(repository, "a.txt"), "text\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  git("worktree", "add", "-q", worktree);
  const suite: VerificationSuite = {
    schemaVersion: 1,
    suiteId: "project.check",
    stopOnFailure: true,
    commands: [
      {
        commandId: "check",
        executable: "node",
        arguments: ["-e", script],
        cwd: ".",
        timeoutMs: 30_000,
        maxOutputBytes: 1024,
        environmentVariableNames: [],
      },
    ],
  };
  const { verifier } = await prepareRunVerification({
    repositoryRoot: worktree,
    suiteIds: [],
    artifactStore: await FileSystemCas.open(resolve(base, "cas")),
  });
  const { revision, gitEntry } = await captureRepositorySnapshot(worktree);
  await between(worktree);
  return verifier.verify({
    suite,
    repositoryRoot: worktree,
    repositoryRevision: revision,
    gitEntry,
  });
}

it("refuses the result of a suite that changed the worktree's Git file", async () => {
  await expect(verify("")).resolves.toMatchObject({ result: { status: "passed" } });
  await rm(base, { recursive: true, force: true });
  await expect(verify('require("node:fs").appendFileSync(".git", "\\n")')).rejects.toMatchObject({
    code: "repository_changed_during_verification",
  });
});

it.each<[string, (worktree: string) => Promise<void>]>([
  ["said something else", (worktree) => appendFile(resolve(worktree, ".git"), "\n")],
  ["was gone", (worktree) => rm(resolve(worktree, ".git"))],
])("starts no suite once the Git file %s after the run was captured", async (_how, between) => {
  const ran = resolve(tmpdir(), `lervo-suite-ran-${randomUUID()}`);
  await expect(
    verify(`require("node:fs").writeFileSync(${JSON.stringify(ran)}, "")`, between),
  ).rejects.toMatchObject({ code: "repository_snapshot_mismatch" });
  await expect(access(ran)).rejects.toMatchObject({ code: "ENOENT" });
});
