import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runFollowCycle } from "../src/host-follow-cycle.js";
import { formatFollowStatus } from "../src/host-follow-format.js";
import { withLastRunPass } from "../src/host-follow-held-pass.js";
import {
  emptyFollowControl,
  readFollowState,
  writeFollowState,
  type HostFollowPass,
  type HostFollowRepositoryResult,
  type HostFollowState,
} from "../src/host-follow-state.js";
import { cleanDirectories, followHarness, release, upgradeResult } from "./host-follow-fixture.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
  await cleanDirectories();
});

const blocked = [{ stage: "node", reason: "node_root_move_store_diverged" }];

/** A repository on disk with a few files, including Lervo state a pass could otherwise touch. */
async function repositoryOnDisk(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lervo-held-repository-")));
  directories.push(root);
  await mkdir(join(root, ".lervo", "state", "upgrade"), { recursive: true });
  await writeFile(join(root, "README.md"), "# held\n");
  await writeFile(join(root, ".lervo", "state", "upgrade", "node-failure.json"), "{}\n");
  return root;
}

async function snapshot(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files[relative(root, path)] = (await readFile(path)).toString("base64");
  }
  return files;
}

const status = (state: HostFollowState) =>
  formatFollowStatus({
    state,
    control: emptyFollowControl(),
    activeVersion: "9.9.10",
    service: null,
    serviceDefinition: "current",
    holds: [],
    attention: [],
  });

/** A host whose repository on disk is blocked by a refused Node move, then held by the owner. */
async function heldHarness() {
  const harness = await followHarness();
  const root = await repositoryOnDisk();
  const held = new Set<string>();
  let clock = "2026-11-17T00:00:00.000Z";
  harness.upgrade.now = () => new Date(clock);
  harness.dependencies.listRepositories = async () => [root, "/repositories/two"];
  harness.dependencies.repositoryHeld = async (repositoryRoot) => held.has(repositoryRoot);
  harness.behavior.current = (args) =>
    args[2] === root
      ? upgradeResult("blocked", { planId: "plan_move", blockedStages: blocked })
      : upgradeResult("current");
  return {
    harness,
    root,
    hold: () => held.add(root),
    at: (time: string) => {
      clock = time;
    },
  };
}

describe("a held repository's last recorded block reason (ADR-0561)", () => {
  it("shows the reasons and time of the last pass that ran it, and leaves its files untouched", async () => {
    const { harness, root, hold, at } = await heldHarness();
    expect(await runFollowCycle(harness.dependencies)).toMatchObject({
      outcome: "repositories_upgraded",
    });
    hold();
    const before = await snapshot(root);
    harness.calls.splice(0);
    at("2026-11-18T00:00:00.000Z");
    harness.releases.push(release("9.9.10"));
    expect(await runFollowCycle(harness.dependencies)).toMatchObject({ outcome: "upgraded" });

    expect(harness.calls.some((call) => call.args.includes(root))).toBe(false);
    expect(await snapshot(root)).toEqual(before);
    const state = await readFollowState(harness.layout);
    const entry = state.lastPass?.repositories.find((item) => item.repositoryRoot === root);
    expect(entry).toMatchObject({
      outcome: "blocked",
      code: "repository_owner_hold",
      rounds: 0,
      finishedAt: "2026-11-18T00:00:00.000Z",
      lastRunPass: {
        finishedAt: "2026-11-17T00:00:00.000Z",
        outcome: "blocked",
        code: "upgrade_plan_blocked",
        blockedStages: blocked,
      },
    });
    expect(entry).not.toHaveProperty("blockedStages");
    expect(status(state)).toContain(
      `${root}: blocked (repository_owner_hold); last pass (2026-11-17T00:00:00.000Z) was blocked by node (node_root_move_store_diverged)`,
    );

    // A later recheck of the still-held repository keeps the time of the pass that ran it.
    await harness.runActive();
    at("2026-11-18T02:00:00.000Z");
    expect(await runFollowCycle(harness.dependencies)).toMatchObject({
      outcome: "repositories_retried",
    });
    expect(harness.calls.some((call) => call.args.includes(root))).toBe(false);
    expect(await snapshot(root)).toEqual(before);
    const later = await readFollowState(harness.layout);
    expect(later.lastPass?.repositories.find((item) => item.repositoryRoot === root)).toMatchObject(
      {
        finishedAt: "2026-11-18T02:00:00.000Z",
        lastRunPass: { finishedAt: "2026-11-17T00:00:00.000Z", blockedStages: blocked },
      },
    );
  });

  it("says no recorded pass for a repository held before the follower ever ran it", async () => {
    const { harness, root, hold } = await heldHarness();
    hold();
    const before = await snapshot(root);
    expect(await runFollowCycle(harness.dependencies)).toMatchObject({
      outcome: "repositories_upgraded",
    });
    expect(harness.calls.some((call) => call.args.includes(root))).toBe(false);
    expect(await snapshot(root)).toEqual(before);
    const state = await readFollowState(harness.layout);
    const entry = state.lastPass?.repositories.find((item) => item.repositoryRoot === root);
    expect(entry).toMatchObject({ code: "repository_owner_hold" });
    expect(entry).not.toHaveProperty("lastRunPass");
    expect(status(state)).toContain(`${root}: blocked (repository_owner_hold); no recorded pass`);
    expect(status(state)).not.toContain("last pass (");
  });
});

const entry = (fields: Partial<HostFollowRepositoryResult>): HostFollowRepositoryResult => ({
  repositoryRoot: "/r/argo",
  outcome: "blocked",
  status: null,
  code: "repository_owner_hold",
  rounds: 0,
  appliedStages: [],
  pendingStages: [],
  planId: null,
  attempts: 0,
  nextAttemptAt: null,
  waitMs: null,
  applyMs: null,
  elapsedMs: 0,
  ...fields,
});

const pass = (repositories: HostFollowRepositoryResult[]): HostFollowPass => ({
  cliTarget: "/cli/old",
  version: "0.73.0",
  finishedAt: "2026-11-16T00:00:00.000Z",
  outcome: "blocked",
  repositories,
});

describe("the held entry's record of the last pass that ran it", () => {
  it("takes an earlier CLI's run entry with the recorded pass's time and a held entry's record as it is", () => {
    const run = entry({ code: "upgrade_plan_blocked", status: "blocked", blockedStages: blocked });
    expect(withLastRunPass(entry({}), pass([run])).lastRunPass).toEqual({
      finishedAt: "2026-11-16T00:00:00.000Z",
      outcome: "blocked",
      code: "upgrade_plan_blocked",
      blockedStages: blocked,
    });
    const record = {
      finishedAt: "2026-11-10T00:00:00.000Z",
      outcome: "current" as const,
      code: null,
      blockedStages: [],
    };
    expect(withLastRunPass(entry({}), pass([entry({ lastRunPass: record })])).lastRunPass).toEqual(
      record,
    );
    // A held entry of an earlier CLI recorded no reasons, and none is made up.
    expect(withLastRunPass(entry({}), pass([entry({})]))).not.toHaveProperty("lastRunPass");
    expect(withLastRunPass(entry({}), null)).not.toHaveProperty("lastRunPass");
    // Only a held entry carries the record.
    expect(withLastRunPass(run, pass([entry({ lastRunPass: record })]))).toBe(run);
  });

  it("refuses follower state whose record is malformed, as for any other entry field", async () => {
    const { harness } = await heldHarness();
    const bad = entry({ lastRunPass: { finishedAt: 1 } as never });
    await writeFollowState(harness.layout, {
      ...(await readFollowState(harness.layout)),
      lastPass: pass([bad]),
    });
    await expect(readFollowState(harness.layout)).rejects.toMatchObject({
      code: "host_follow_state_invalid",
    });
  });
});
