import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import {
  createNodeFleetOnboardingPlan,
  listNodeFleetInstances,
  nodeFleetPredecessorHealthPath,
  nodeFleetPredecessorRepositoryRoot,
  registerNodeFleetInstance,
  registerRepository,
  repositoryRegistryPathBesideNodeFleet,
} from "../src/index.js";

const projectId = "prj_moveabcd12345678";
const nodeId = "node_move_device_01";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** One checkout; the same `createdAt` gives the same repository identity hash. */
async function checkout(parent: string, name: string, createdAt = "2026-08-25T00:00:00.000Z") {
  const root = resolve(parent, name);
  await mkdir(root);
  await applyInitPlan(
    await createInitPlan({ root, name: "argo", projectId, now: new Date(createdAt) }),
  );
  const manifestPath = resolve(root, ".lervo/project.yaml");
  const source = await readFile(manifestPath, "utf8");
  await writeFile(manifestPath, source.replace("hubSyncEnabled: false", "hubSyncEnabled: true"));
  return realpath(root);
}

/** Every file below a root with its content digest, to prove a checkout was left untouched. */
async function tree(root: string): Promise<Record<string, string>> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files: Record<string, string> = {};
  for (const entry of entries.filter((item) => item.isFile())) {
    const path = resolve(entry.parentPath, entry.name);
    files[path] = createHash("sha256")
      .update(await readFile(path))
      .digest("hex");
  }
  return files;
}

/** A Node registered at the old checkout; the owner now works in a second checkout. */
async function movedFixture(options: { registerNewCheckout?: boolean; createdAt?: string } = {}) {
  const parent = await mkdtemp(resolve(tmpdir(), "lervo-node-fleet-move-"));
  roots.push(parent);
  const previous = await checkout(parent, "orca-argo");
  const next = await checkout(parent, "lervo-argo", options.createdAt);
  const registryPath = resolve(parent, "state/node-fleet.json");
  const registered = await registerNodeFleetInstance({
    registryPath,
    repositoryRoot: previous,
    nodeId,
    destinationId: "hub:argo",
    runtimeVersion: "0.30.0",
    serviceManager: "launchd",
    now: new Date("2026-11-01T00:00:00.000Z"),
  });
  if (options.registerNewCheckout !== false)
    await registerRepository({
      registryPath: repositoryRegistryPathBesideNodeFleet(registryPath),
      repositoryRoot: next,
    });
  const coordinates = {
    registryPath,
    repositoryRoot: next,
    nodeId,
    destinationId: "hub:argo",
    runtimeVersion: "0.31.0",
    serviceManager: "launchd" as const,
  };
  return { parent, previous, next, registryPath, registered, coordinates };
}

describe("moving a registered Node to another checkout (ADR-0672)", () => {
  it("plans a move that keeps the service identity and reads health at the old checkout", async () => {
    const f = await movedFixture();
    const plan = await createNodeFleetOnboardingPlan({
      ...f.coordinates,
      homeDirectory: resolve(f.parent, "home"),
    });
    expect(plan.registry.reconciliation).toBe("move");
    expect(plan.registry.current?.repositoryRoot).toBe(f.previous);
    expect(plan.desired.repositoryRoot).toBe(f.next);
    expect(plan.desired.serviceInstanceId).toBe(f.registered.registration.serviceInstanceId);
    expect(plan.desired.serviceIdentity).toBe(f.registered.registration.serviceIdentity);
    expect(plan.actions).toContainEqual(
      expect.objectContaining({ code: "move_fleet_instance", state: "required" }),
    );
    expect(nodeFleetPredecessorRepositoryRoot(plan)).toBe(f.previous);
    expect(nodeFleetPredecessorHealthPath(plan)).toBe(f.registered.registration.healthPath);
    expect(plan.desired.healthPath.startsWith(f.next)).toBe(true);
  });

  it("records the move once, keeps its registration time, and leaves the old checkout alone", async () => {
    const f = await movedFixture();
    const before = await tree(f.previous);
    const moved = await registerNodeFleetInstance({
      ...f.coordinates,
      now: new Date("2026-11-29T00:00:00.000Z"),
    });
    expect(moved.change).toBe("moved");
    expect(moved.registration).toMatchObject({
      repositoryRoot: f.next,
      serviceInstanceId: f.registered.registration.serviceInstanceId,
      registeredAt: f.registered.registration.registeredAt,
    });
    expect(await listNodeFleetInstances(f.registryPath)).toEqual([moved.registration]);
    expect(await tree(f.previous)).toEqual(before);
    // The moved registration is now the current one, so the next plan has nothing to move.
    const settled = await createNodeFleetOnboardingPlan({
      ...f.coordinates,
      runtimeVersion: "0.31.0",
      homeDirectory: resolve(f.parent, "home"),
    });
    expect(settled.registry.reconciliation).toBe("unchanged");
  });

  it.each([
    ["the new checkout is not registered on this host", { registerNewCheckout: false }],
    ["the checkout has another repository identity", { createdAt: "2026-09-01T00:00:00.000Z" }],
  ])("keeps the project conflict when %s", async (_case, options) => {
    const f = await movedFixture(options);
    const registry = await readFile(f.registryPath);
    await expect(createNodeFleetOnboardingPlan(f.coordinates)).rejects.toMatchObject({
      code: "node_fleet_project_conflict",
    });
    await expect(registerNodeFleetInstance(f.coordinates)).rejects.toMatchObject({
      code: "node_fleet_project_conflict",
    });
    expect(await readFile(f.registryPath)).toEqual(registry);
  });

  it("keeps the project conflict for another Node identity at the new checkout", async () => {
    const f = await movedFixture();
    const registry = await readFile(f.registryPath);
    const otherNode = { ...f.coordinates, nodeId: "node_move_device_02" };
    await expect(createNodeFleetOnboardingPlan(otherNode)).rejects.toMatchObject({
      code: "node_fleet_project_conflict",
    });
    await expect(registerNodeFleetInstance(otherNode)).rejects.toMatchObject({
      code: "node_fleet_project_conflict",
    });
    expect(await readFile(f.registryPath)).toEqual(registry);
  });

  it("keeps the project conflict when the host registry names a third checkout", async () => {
    const f = await movedFixture({ registerNewCheckout: false });
    const third = await checkout(f.parent, "third-argo");
    await registerRepository({
      registryPath: repositoryRegistryPathBesideNodeFleet(f.registryPath),
      repositoryRoot: third,
    });
    await expect(createNodeFleetOnboardingPlan(f.coordinates)).rejects.toMatchObject({
      code: "node_fleet_project_conflict",
    });
  });
});
