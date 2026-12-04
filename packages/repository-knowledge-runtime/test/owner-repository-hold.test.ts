import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { holdRepository, releaseRepositoryHold } from "@lervo/repository-registry";
import { afterEach, expect, it } from "vitest";

import type { ConvergenceContinuity } from "../src/convergence-continuity.js";
import { ConvergenceOwnership } from "../src/convergence-owner.js";
import { LOCAL_BASE_RECORD_PATH, localBaseKeeper } from "../src/local-base-alignment.js";
import { startAutonomousKnowledgeWorker } from "../src/loop.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { writeHostConfig } from "./convergence-owner-hosts.js";
import { fixture } from "./fixture.js";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
const previous = process.env.LERVO_USER_STATE_DIRECTORY;
const directories: string[] = [];
afterEach(async () => {
  if (previous === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = previous;
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

it("applies nothing while the owner holds the repository, then resumes on release (ADR-0561)", async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-owner-hold-state-"));
  directories.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
  const f = await fixture(true);
  fixtures.push(f);
  await holdRepository({ repositoryRoot: f.root, reason: "later" });
  const run = () =>
    runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "held",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
    });
  const head = f.events.latest()?.eventHash ?? null;
  expect(await run()).toEqual({ status: "busy", reason: "repository_owner_hold" });
  // No provider call, no event, and no repository write happened under the hold.
  await expect(readFile(f.log)).rejects.toMatchObject({ code: "ENOENT" });
  expect(f.events.latest()?.eventHash ?? null).toBe(head);
  await releaseRepositoryHold({ repositoryRoot: f.root });
  expect(await run()).not.toMatchObject({ reason: "repository_owner_hold" });
}, 60_000);

it("keeps no local base and reconciles no continuity while the owner holds the repository", async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-owner-hold-resident-"));
  directories.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
  const f = await fixture(true);
  fixtures.push(f);
  await holdRepository({ repositoryRoot: f.root, reason: "later" });
  await writeHostConfig(f.root, {
    hostId: `hst_${"3".repeat(32)}`,
    label: "mac",
    mode: "standalone",
  });
  const ownership = new ConvergenceOwnership({ storage: f.storage, provider: "claude" });
  // This host owns convergence, so only the hold keeps the local base from being kept.
  expect(await ownership.observe()).toMatchObject({ role: "owner" });
  const calls = { continuity: 0, keepLocalBase: 0 };
  const cycles: unknown[] = [];
  const stop = startAutonomousKnowledgeWorker({
    storage: f.storage,
    workerId: "held-resident",
    provider: "claude",
    executable: f.executable,
    admissionDirectory: f.admissionDirectory,
    subscribe: () => () => undefined,
    onCycle: (result) => cycles.push(result),
    onFailure: () => undefined,
    intervalMilliseconds: 100,
    reconcileCeilingMilliseconds: 1_000,
    ownership,
    // Continuity renews the delegation and the base branch follows its remote copy (ADR-0704);
    // a held repository runs none of it.
    keepLocalBase: async () => {
      calls.keepLocalBase += 1;
    },
    continuity: {
      inputPaths: () => [],
      turn: async () => {
        calls.continuity += 1;
        return { status: "reconciled", state: null };
      },
    } as unknown as ConvergenceContinuity,
  });
  try {
    const deadline = Date.now() + 30_000;
    while (cycles.length === 0 && Date.now() < deadline)
      await new Promise((done) => setTimeout(done, 25));
    expect(cycles[0]).toEqual({ status: "busy", reason: "repository_owner_hold" });
    // Several continuity ticks and reconcile delays pass with the hold in place.
    await new Promise((done) => setTimeout(done, 1_500));
    expect(calls).toEqual({ continuity: 0, keepLocalBase: 0 });
  } finally {
    await stop();
  }
}, 60_000);

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Owner",
      GIT_AUTHOR_EMAIL: "owner@example.invalid",
      GIT_COMMITTER_NAME: "Owner",
      GIT_COMMITTER_EMAIL: "owner@example.invalid",
    },
  }).trim();
}

it("fetches and follows a remote base another clone advanced, in one owner cycle (ADR-0704)", async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-owner-local-base-"));
  directories.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
  const f = await fixture(true);
  fixtures.push(f);
  await writeHostConfig(f.root, {
    hostId: `hst_${"4".repeat(32)}`,
    label: "mac",
    mode: "standalone",
  });
  const remote = join(state, "remote.git");
  const other = join(state, "other");
  git(state, ["init", "--quiet", "--bare", "--initial-branch=main", remote]);
  git(f.root, ["remote", "add", "origin", remote]);
  git(f.root, ["push", "--quiet", "origin", "main"]);
  git(f.root, ["remote", "set-head", "origin", "main"]);
  git(state, ["clone", "--quiet", remote, other]);
  await writeFile(join(other, "remote-only.md"), "landed elsewhere\n");
  git(other, ["add", "remote-only.md"]);
  git(other, ["commit", "--quiet", "--no-verify", "-m", "land elsewhere"]);
  git(other, ["push", "--quiet", "origin", "main"]);
  const tip = git(other, ["rev-parse", "HEAD"]);
  // The checkout has not fetched since, so only the owner cycle's own fetch can see the tip.
  expect(git(f.root, ["rev-parse", "refs/remotes/origin/main"])).not.toBe(tip);
  const ownership = new ConvergenceOwnership({ storage: f.storage, provider: "claude" });
  expect(await ownership.observe()).toMatchObject({ role: "owner" });
  const failures: unknown[] = [];
  const stop = startAutonomousKnowledgeWorker({
    storage: f.storage,
    workerId: "owner-local-base",
    provider: "claude",
    executable: f.executable,
    admissionDirectory: f.admissionDirectory,
    subscribe: () => () => undefined,
    onFailure: (error) => failures.push(error),
    intervalMilliseconds: 100,
    reconcileCeilingMilliseconds: 1_000,
    ownership,
    keepLocalBase: localBaseKeeper(f.root),
  });
  const record = resolve(f.root, LOCAL_BASE_RECORD_PATH);
  try {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const kept = await readFile(record, "utf8").catch(() => null);
      if (kept !== null && git(f.root, ["rev-parse", "refs/remotes/origin/main"]) === tip) break;
      await new Promise((done) => setTimeout(done, 50));
    }
  } finally {
    await stop();
  }
  expect(failures).toEqual([]);
  expect(git(f.root, ["rev-parse", "refs/remotes/origin/main"])).toBe(tip);
  // The base now holds the remote tip, with any Lervo commit of the cycle replayed on top.
  git(f.root, ["merge-base", "--is-ancestor", tip, "HEAD"]);
  expect(JSON.parse(await readFile(record, "utf8"))).not.toHaveProperty("localBase.hold");
}, 60_000);
