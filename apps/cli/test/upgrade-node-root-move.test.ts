import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { recordCheckoutEvent } from "./event-history-fixture.js";

import { inspectRegisteredNodeUpgrade, applyRegisteredNodeUpgrade } from "../src/upgrade-node.js";

const fixture = vi.hoisted(() => ({
  registration: {} as Record<string, unknown>,
  plan: {} as Record<string, unknown>,
  launcher: {} as Record<string, unknown>,
  config: "",
  executable: "",
  apply: vi.fn(),
}));
vi.mock("@lervo/repository-registry", async (original) => ({
  ...(await original<typeof import("@lervo/repository-registry")>()),
  listNodeFleetInstances: async () => [fixture.registration],
  createNodeFleetOnboardingPlan: async () => fixture.plan,
}));
vi.mock("../src/node-service-coordinates.js", () => ({
  readNodeServiceCoordinates: async () => ({
    executable: fixture.executable,
    config: fixture.config,
  }),
}));
vi.mock("../src/node-service-tool-directories.js", () => ({
  nodeServiceToolDirectories: async () => ({ directories: [], missing: [] }),
}));
vi.mock("../src/node-config-executable-upgrade.js", () => ({
  inspectNodeConfigExecutables: async () => ({ stage: { config: "current" } }),
  nodeConfigExecutablesPending: () => false,
}));
vi.mock("../src/node-fleet-apply.js", () => ({
  inspectNodeFleetStatus: async () => ({ instances: [] }),
  applyNodeFleetOnboarding: (...args: unknown[]) => fixture.apply(...args),
}));
vi.mock("../src/node-fleet-runtime-material.js", async (original) => ({
  ...(await original<typeof import("../src/node-fleet-runtime-material.js")>()),
  describeInstalledNodeLauncher: async () => fixture.launcher,
}));

let parent: string;
let previous: string;
let next: string;
const original = (root: string) =>
  `${JSON.stringify({ schemaVersion: 1, repositoryRoot: root, hub: { destinationId: "hub:argo" } }, null, 2)}\n`;

beforeEach(async () => {
  parent = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-upgrade-root-move-")));
  previous = resolve(parent, "orca/argo");
  next = resolve(parent, "Lervo/argo");
  await mkdir(previous, { recursive: true });
  await mkdir(next, { recursive: true });
  await mkdir(resolve(parent, "nodes"));
  fixture.config = resolve(parent, "nodes/config.json");
  await writeFile(fixture.config, original(previous), { mode: 0o600 });
  fixture.executable = resolve(parent, "runtimes/old/launcher");
  fixture.launcher = { launcher: resolve(parent, "runtimes/new/launcher"), hash: "sha256:new" };
  fixture.registration = {
    projectId: "prj_argo12345678",
    repositoryRoot: previous,
    nodeId: "node_argo_macbook",
    destinationId: "hub:argo",
    serviceManager: "launchd",
    runtimeVersion: "0.31.0",
  };
  fixture.plan = {
    planId: "nfp_move",
    desired: {
      repositoryRoot: next,
      healthPath: resolve(next, ".lervo/state/node-runtime-health.json"),
      runtimeVersion: "0.31.0",
      serviceManager: "launchd",
      serviceInstanceId: "nfi_0123456789abcdef01234567",
    },
    registry: {
      reconciliation: "move",
      current: {
        repositoryRoot: previous,
        healthPath: resolve(previous, ".lervo/state/node-runtime-health.json"),
      },
    },
    service: {
      legacyTargetState: "absent",
      targetState: "present_unverified",
      targetPath: resolve(parent, "service.plist"),
      targetContentHash: `sha256:${"b".repeat(64)}`,
    },
  };
  fixture.apply.mockReset();
});
afterEach(async () => {
  await rm(parent, { recursive: true, force: true });
});

describe("repository upgrade of a Node registered at another checkout (ADR-0672)", () => {
  it("plans a safe move and applies a candidate that rewrites only the repository root", async () => {
    const result = await inspectRegisteredNodeUpgrade(next, "prj_argo12345678", "0.31.0");
    const sha256 = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
    expect(result.stage).toMatchObject({
      disposition: "safe_apply",
      reason: "node_repository_root_moved",
      repositoryRootMove: {
        sourceHash: sha256(original(previous)),
        movedHash: sha256(original(next)),
        targetStore: "absent",
      },
    });
    expect(JSON.stringify(result.stage)).not.toContain(parent);
    expect(result.replaceDeployment).toBe(true);
    let candidate = "";
    fixture.apply.mockImplementation(async (input: { configurationSource: string }) => {
      candidate = await readFile(input.configurationSource, "utf8");
      return { readiness: { status: "ready" } };
    });
    await applyRegisteredNodeUpgrade(result);
    expect(candidate).toBe(original(next));
    // Only the guarded transition writes the configuration; the apply keeps an owner-only backup.
    expect(await readFile(fixture.config, "utf8")).toBe(original(previous));
    const backups = (await readdir(resolve(parent, "nodes"))).filter((name) =>
      name.startsWith("config.json.pre-root-move-"),
    );
    expect(backups).toHaveLength(1);
    expect(await readFile(resolve(parent, "nodes", backups[0]!), "utf8")).toBe(original(previous));
    expect(await readdir(previous)).toEqual([]);
  });

  it("blocks a move whose configuration names neither checkout", async () => {
    const third = resolve(parent, "third");
    await mkdir(third);
    await writeFile(fixture.config, original(third), { mode: 0o600 });
    const result = await inspectRegisteredNodeUpgrade(next, "prj_argo12345678", "0.31.0");
    expect(result.stage).toMatchObject({
      disposition: "blocked",
      reason: "node_repository_root_move_blocked",
    });
    expect(result.stage.repositoryRootMove).toBeUndefined();
    expect(result.replaceDeployment).toBe(false);
  });

  it("holds a move into another event history as Lervo debt with both histories named", async () => {
    // Each checkout of the project recorded its own history, as argo's two checkouts did.
    for (const [root, events] of [
      [previous, 3],
      [next, 1],
    ] as const) {
      await applyInitPlan(
        await createInitPlan({ root, name: "argo", projectId: "prj_argo12345678" }),
      );
      for (let index = 0; index < events; index += 1) await recordCheckoutEvent(root);
    }
    const result = await inspectRegisteredNodeUpgrade(next, "prj_argo12345678", "0.31.0");
    expect(result.stage).toMatchObject({
      disposition: "lervo_debt",
      reason: "node_root_move_store_diverged",
      repositoryRootMoveStores: {
        source: { eventCount: 3 },
        target: { eventCount: 1 },
      },
    });
    const stores = result.stage.repositoryRootMoveStores!;
    expect(stores.source.genesisEventId).not.toBe(stores.target.genesisEventId);
    expect(result.stage.blockers?.[0]?.code).toBe("node_root_move_store_diverged");
    expect(result.stage.blockers?.[0]?.message).toContain(
      `genesis ${stores.source.genesisEventId}, 3 events`,
    );
    expect(result.stage.blockers?.[0]?.message).toContain(
      `genesis ${stores.target.genesisEventId}, 1 event`,
    );
    expect(result.stage.repositoryRootMove).toBeUndefined();
    expect(result.replaceDeployment).toBe(false);
    expect(JSON.stringify(result.stage)).not.toContain(parent);
    // Refused before any write: no backup, no candidate, the configuration unchanged.
    expect(await readdir(resolve(parent, "nodes"))).toEqual(["config.json"]);
    expect(await readFile(fixture.config, "utf8")).toBe(original(previous));
  });

  it("blocks a move that a legacy singleton transition would accompany", async () => {
    (fixture.plan.service as Record<string, unknown>).legacyTargetState = "present_unverified";
    const result = await inspectRegisteredNodeUpgrade(next, "prj_argo12345678", "0.31.0");
    expect(result.stage).toMatchObject({
      disposition: "blocked",
      reason: "node_repository_root_move_blocked",
    });
  });
});
