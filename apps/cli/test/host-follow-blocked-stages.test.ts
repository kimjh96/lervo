import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runFollowCycle } from "../src/host-follow-cycle.js";
import { formatFollowStatus } from "../src/host-follow-format.js";
import { readActiveCli } from "../src/host-follow-runtime.js";
import {
  emptyFollowControl,
  readFollowState,
  type HostFollowState,
} from "../src/host-follow-state.js";
import { runRepositoryPass } from "../src/host-repository-pass.js";
import {
  parseRepositoryUpgradeOutput,
  type RepositoryUpgradeInvocation,
} from "../src/host-repository-upgrade-runner.js";
import { hostUpgradeLayout } from "../src/host-upgrade-layout.js";
import { cleanDirectories, followHarness, release, upgradeResult } from "./host-follow-fixture.js";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
  await cleanDirectories();
});

/** A host whose first follow cycle already ran the repository pass for v9.9.9. */
async function settledHarness() {
  const harness = await followHarness();
  expect(await runFollowCycle(harness.dependencies)).toMatchObject({
    outcome: "repositories_upgraded",
  });
  harness.calls.splice(0);
  return harness;
}

/** The plan `lervo upgrade --json` prints for a Node move the event stores refuse (ADR-0676). */
const refusedMovePlan = JSON.stringify({
  planKind: "repository_upgrade",
  status: "blocked",
  planId: "plan_move",
  applicableStages: [],
  stages: {
    runtimeRetention: { disposition: "current", reason: "nothing_to_retain" },
    knowledge: { disposition: "current", reason: "knowledge_current" },
    node: {
      disposition: "blocked",
      reason: "node_root_move_store_diverged",
      blockers: [{ code: "node_root_move_store_diverged", message: "…" }],
    },
  },
});

describe("blocked stages in the host follower's repository entries", () => {
  it("reads each blocked stage with its reason code from a plan or a receipt, and nothing else", () => {
    expect(parseRepositoryUpgradeOutput(refusedMovePlan)).toMatchObject({
      kind: "result",
      status: "blocked",
      blockedStages: [{ stage: "node", reason: "node_root_move_store_diverged" }],
    });
    expect(
      parseRepositoryUpgradeOutput(
        JSON.stringify({
          status: "blocked",
          pending: [
            { stage: "node", disposition: "blocked", reason: "node_root_move_store_unreadable" },
            { stage: "knowledge", disposition: "lervo_debt", reason: "owner_hold" },
            // Never a path, a message, or a stage of an unexpected shape.
            { stage: "event_writer", disposition: "blocked", reason: "/home/someone/.lervo" },
            { stage: "Node Stage", disposition: "blocked", reason: "node_blocked" },
          ],
        }),
      ),
    ).toMatchObject({
      blockedStages: [{ stage: "node", reason: "node_root_move_store_unreadable" }],
    });
    expect(parseRepositoryUpgradeOutput(JSON.stringify({ status: "current" }))).not.toHaveProperty(
      "blockedStages",
    );
  });

  it("keeps a refused move's stage and reason in a blocked entry and goes on to the next repository", async () => {
    const scripts: Record<string, RepositoryUpgradeInvocation[]> = {
      "/r/argo": [parseRepositoryUpgradeOutput(refusedMovePlan)],
      "/r/other": [parseRepositoryUpgradeOutput(JSON.stringify({ status: "current" }))],
    };
    const pass = await runRepositoryPass(["/r/argo", "/r/other"], {
      run: async (args) => scripts[args[2] as string]!.shift()!,
    });
    expect(pass.outcome).toBe("blocked");
    expect(pass.repositories[0]).toMatchObject({
      outcome: "blocked",
      code: "upgrade_plan_blocked",
      rounds: 1,
      blockedStages: [{ stage: "node", reason: "node_root_move_store_diverged" }],
    });
    expect(pass.repositories[1]).toMatchObject({ outcome: "current" });
    expect(pass.repositories[1]).not.toHaveProperty("blockedStages");
  });

  it("round-trips the reason in follower state and shows it in the status", async () => {
    const home = await mkdtemp(join(tmpdir(), "lervo-follow-blocked-"));
    homes.push(home);
    const layout = hostUpgradeLayout({ homeDirectory: home, platform: "linux" });
    await mkdir(dirname(layout.follow.statePath), { recursive: true });
    const entry = {
      repositoryRoot: "/repositories/argo",
      outcome: "blocked",
      status: "blocked",
      code: "upgrade_plan_blocked",
      rounds: 1,
      appliedStages: [],
      pendingStages: [],
      planId: "plan_move",
      attempts: 0,
      nextAttemptAt: null,
      waitMs: null,
      applyMs: null,
      elapsedMs: 10,
      blockedStages: [{ stage: "node", reason: "node_root_move_store_diverged" }],
    };
    const state = {
      schemaVersion: 1,
      repository: null,
      lastCheckAt: null,
      lastSeenTag: null,
      consecutiveSourceFailures: 0,
      lastOutcome: null,
      failedTags: [],
      inFlight: null,
      installFailures: null,
      lastPass: {
        cliTarget: "/cli/0.31.1",
        version: "0.31.1",
        finishedAt: "2026-11-29T12:00:00.000Z",
        outcome: "blocked",
        repositories: [entry],
      },
    };
    await writeFile(layout.follow.statePath, JSON.stringify(state));
    const read = await readFollowState(layout);
    expect(read.lastPass?.repositories[0]?.blockedStages).toEqual(entry.blockedStages);
    expect(
      formatFollowStatus({
        state: read as HostFollowState,
        control: emptyFollowControl(),
        activeVersion: "0.31.1",
        service: null,
        serviceDefinition: { status: "missing" } as never,
        holds: [],
        attention: [],
      }),
    ).toContain(
      "/repositories/argo: blocked (upgrade_plan_blocked), blocked node (node_root_move_store_diverged)",
    );
  });

  it("keeps a release active while one repository's Node move is refused, with its reason", async () => {
    // ADR-0676: the refusal is that repository's block, never the host's, so nothing restarts a
    // Node or rolls the host back.
    const harness = await settledHarness();
    const blocked = [{ stage: "node", reason: "node_root_move_store_diverged" }];
    harness.behavior.current = (args, version) =>
      version === "9.9.10" && args[2] === "/repositories/one"
        ? upgradeResult("blocked", { planId: "plan_move", blockedStages: blocked })
        : upgradeResult("current");
    harness.releases.push(release("9.9.10"));
    const result = await runFollowCycle(harness.dependencies);
    expect(result).toMatchObject({ outcome: "upgraded", handover: true });
    expect(result.pass?.repositories).toMatchObject([
      { repositoryRoot: "/repositories/one", outcome: "blocked", code: "upgrade_plan_blocked" },
      { repositoryRoot: "/repositories/two", outcome: "current" },
    ]);
    expect(
      harness.calls.some(
        (call) => call.args[2] === "/repositories/one" && call.args.includes("--apply"),
      ),
    ).toBe(false);
    expect((await readActiveCli(harness.layout)).version).toBe("9.9.10");
    const state = await readFollowState(harness.layout);
    expect(state.failedTags).toEqual([]);
    expect(state.lastPass?.repositories[0]?.blockedStages).toEqual(blocked);
  });

  it("keeps a release active when a move planned as safe is refused at apply", async () => {
    // The stores changed after planning, so apply refuses before any write: a repository failure
    // retried on its own schedule, not a host failure.
    const harness = await settledHarness();
    harness.behavior.current = (args, version) => {
      if (version !== "9.9.10" || args[2] !== "/repositories/one") return upgradeResult("current");
      return args.includes("--apply")
        ? { kind: "failed", code: "node_root_move_store_diverged" }
        : upgradeResult("ready", { planId: "plan_move" });
    };
    harness.releases.push(release("9.9.10"));
    const result = await runFollowCycle(harness.dependencies);
    expect(result).toMatchObject({ outcome: "upgraded", handover: true });
    expect(result.pass?.repositories).toMatchObject([
      {
        repositoryRoot: "/repositories/one",
        outcome: "failed",
        code: "node_root_move_store_diverged",
      },
      { repositoryRoot: "/repositories/two", outcome: "current" },
    ]);
    expect((await readActiveCli(harness.layout)).version).toBe("9.9.10");
    expect((await readFollowState(harness.layout)).failedTags).toEqual([]);
  });
});
