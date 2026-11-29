import { createHash } from "node:crypto";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  SQLiteNodeWorkAdmission,
  nodeWorkAdmissionDatabasePath,
  nodeWorkAdmissionScope,
  type NodeWorkSession,
} from "@lervo/node-work-admission";
import {
  createNodeFleetOnboardingPlan,
  listNodeFleetInstances,
  registerRepository,
  repositoryRegistryPathBesideNodeFleet,
  unregisterRepository,
} from "@lervo/repository-registry";
import { afterEach, describe, expect, it } from "vitest";

import { recordCheckoutEvent } from "./event-history-fixture.js";
import { runCli } from "../src/main.js";
import { applyNodeFleetOnboarding } from "../src/node-fleet-apply.js";
import {
  inspectNodeRepositoryRootMove,
  prepareNodeRepositoryRootMove,
} from "../src/node-repository-root-move.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const nodeId = "node_argo_device_01";
const sha256 = (bytes: string | Uint8Array): string =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

function io(cwd: string) {
  return { cwd, stdout: () => undefined, stderr: () => undefined };
}

function health(startedAt: string, updatedAt: string) {
  return {
    schemaVersion: 1 as const,
    status: "ready" as const,
    processId: 4321,
    startedAt,
    updatedAt,
    sync: { status: "ready" as const },
    workstreamReplication: { status: "ready" as const },
    workspaceCoordination: { status: "disabled" as const },
    remoteControl: { status: "disabled" as const },
  };
}

/** Every checkout file except the work admission store, which only the Node's lifecycle writes. */
async function checkoutBytes(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name.startsWith("node-work-admission.sqlite")) continue;
    const path = resolve(entry.parentPath, entry.name);
    files[path] = sha256(await readFile(path));
  }
  return files;
}

/**
 * The argo shape: a Node registered and running at the old checkout, while the host repository
 * registry names the checkout the owner now works in. The fake launchd registers the started
 * Node's work admission session in the store of the root its configuration names.
 */
async function movedNode() {
  const parent = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-node-root-move-")));
  roots.push(parent);
  const previous = resolve(parent, "orca/argo");
  const next = resolve(parent, "Lervo/argo");
  const home = resolve(parent, "home");
  const registry = resolve(parent, "state/node-fleet.json");
  await mkdir(previous, { recursive: true });
  expect(await runCli(["init", "--root", previous, "--name", "argo"], io(parent))).toBe(0);
  const manifestPath = resolve(previous, ".lervo/project.yaml");
  await writeFile(
    manifestPath,
    (await readFile(manifestPath, "utf8")).replace("hubSyncEnabled: false", "hubSyncEnabled: true"),
  );
  await cp(previous, next, { recursive: true });
  const token = resolve(parent, "node.token");
  const config = resolve(parent, "nodes/config.json");
  const executable = resolve(parent, "lervo-node");
  await mkdir(resolve(config, ".."), { mode: 0o700 });
  await writeFile(token, "fixture-token\n", { mode: 0o600 });
  await writeFile(executable, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  await chmod(executable, 0o755);
  await writeFile(
    config,
    `${JSON.stringify(
      {
        schemaVersion: 1,
        repositoryRoot: previous,
        hub: {
          baseUrl: "https://hub.example.test/",
          bearerTokenFile: token,
          destinationId: "hub:argo",
          hubIdentityHash: `sha256:${"a".repeat(64)}`,
        },
        sync: { workerId: "node:argo" },
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );
  const scope = nodeWorkAdmissionScope(config);
  const failure = { startAt: null as string | null };
  let running: { root: string; store: SQLiteNodeWorkAdmission; session: NodeWorkSession } | null =
    null;
  const start = async (): Promise<boolean> => {
    const bytes = await readFile(config, "utf8");
    const root = (JSON.parse(bytes) as { repositoryRoot: string }).repositoryRoot;
    if (failure.startAt === root) return false;
    const store = await SQLiteNodeWorkAdmission.open({ path: nodeWorkAdmissionDatabasePath(root) });
    running = {
      root,
      store,
      session: store.registerSession({ scope, configDigest: sha256(bytes) }),
    };
    return true;
  };
  const stop = () => {
    if (running === null) return;
    running.store.unregisterSession(running.session);
    running.store.close();
    running = null;
  };
  const serviceOptions = {
    platform: "darwin" as const,
    uid: 501,
    homeDirectory: home,
    wait: async () => undefined,
    runCommand: async (_command: string, args: string[]) => {
      if (args[0] === "bootstrap" && !(await start())) return { exitCode: 0 };
      if (args[0] === "bootout") stop();
      if (args[0] === "print")
        return running === null
          ? { exitCode: 1, stdout: "" }
          : { exitCode: 0, stdout: "\tstate = running\n" };
      return { exitCode: 0 };
    },
  };
  const healthReads: string[] = [];
  let reads = 0;
  const ports = (readHealth = true) => ({
    executablePath: executable,
    serviceOptions,
    wait: async () => undefined,
    processRunning: async () => false,
    readHealth: async (path: string) => {
      healthReads.push(path);
      if (!readHealth && path.startsWith(next)) throw new Error("no health yet");
      return health(
        new Date(Date.now() + 1_000).toISOString(),
        new Date(Date.now() + ++reads * 1_000).toISOString(),
      );
    },
  });
  const coordinates = {
    registryPath: registry,
    nodeId,
    destinationId: "hub:argo",
    runtimeVersion: "0.31.0",
    serviceManager: "launchd" as const,
    homeDirectory: home,
  };
  await applyNodeFleetOnboarding({
    plan: await createNodeFleetOnboardingPlan({ ...coordinates, repositoryRoot: previous }),
    configPath: config,
    homeDirectory: home,
    ports: ports(),
  });
  // The owner re-registered the checkout they now work in, as `lervo repository register` does.
  const repositories = repositoryRegistryPathBesideNodeFleet(registry);
  const [registration] = await listNodeFleetInstances(registry);
  await unregisterRepository({ registryPath: repositories, projectId: registration!.projectId });
  await registerRepository({ registryPath: repositories, repositoryRoot: next });
  const plan = await createNodeFleetOnboardingPlan({ ...coordinates, repositoryRoot: next });
  const servicePath = plan.service.targetPath;
  const snapshot = async () => ({
    registry: await readFile(registry, "utf8"),
    config: await readFile(config, "utf8"),
    service: await readFile(servicePath, "utf8"),
  });
  return {
    previous,
    next,
    home,
    registry,
    config,
    plan,
    failure,
    healthReads,
    ports,
    snapshot,
    running: () => running,
    close: stop,
  };
}

type Fixture = Awaited<ReturnType<typeof movedNode>>;

/** The old checkout's admission rows: a refused move never freezes its scope. */
function frozenScopes(root: string): number {
  const database = new DatabaseSync(nodeWorkAdmissionDatabasePath(root), { readOnly: true });
  try {
    const row = database
      .prepare("SELECT COUNT(*) AS count FROM node_work_scope WHERE freeze_token IS NOT NULL")
      .get() as { count: number };
    return Number(row.count);
  } finally {
    database.close();
  }
}

async function prepared(f: Fixture) {
  const move = await inspectNodeRepositoryRootMove(f.config, f.plan);
  if (move.status !== "move") throw new Error(`The move was refused: ${move.reason}`);
  return prepareNodeRepositoryRootMove(f.config, f.plan, move.stage);
}

describe("moving a running repository Node to another checkout (ADR-0672)", () => {
  it("moves the registry, configuration, and running Node while the old checkout stays untouched", async () => {
    const f = await movedNode();
    try {
      expect(f.plan.registry.reconciliation).toBe("move");
      expect(f.running()?.root).toBe(f.previous);
      const original = await readFile(f.config, "utf8");
      const previousBytes = await checkoutBytes(f.previous);
      // A new checkout without an event store keeps the move as it was before ADR-0672's check.
      expect(await inspectNodeRepositoryRootMove(f.config, f.plan)).toMatchObject({
        status: "move",
        stage: { targetStore: "absent" },
      });
      const move = await prepared(f);
      try {
        f.healthReads.length = 0;
        const receipt = await applyNodeFleetOnboarding({
          plan: f.plan,
          configPath: f.config,
          homeDirectory: f.home,
          configurationSource: move.configurationSource,
          ports: f.ports(),
        });
        expect(receipt).toMatchObject({
          service: { change: "upgraded" },
          readiness: { status: "ready" },
          registry: { change: "moved", registration: { repositoryRoot: f.next } },
        });
      } finally {
        await move.cleanup();
      }
      // The baseline comes from the Node being replaced; readiness is observed at the new root.
      expect(f.healthReads[0]?.startsWith(f.previous)).toBe(true);
      expect(f.healthReads.slice(1).every((path) => path.startsWith(f.next))).toBe(true);
      const moved = JSON.parse(await readFile(f.config, "utf8")) as Record<string, unknown>;
      expect(moved).toEqual({ ...JSON.parse(original), repositoryRoot: f.next });
      expect(await readFile(move.backupPath, "utf8")).toBe(original);
      expect(move.backupPath.startsWith(f.previous)).toBe(false);
      expect(f.running()?.root).toBe(f.next);
      expect((await listNodeFleetInstances(f.registry))[0]?.repositoryRoot).toBe(f.next);
      expect(await checkoutBytes(f.previous)).toEqual(previousBytes);
    } finally {
      f.close();
    }
  });

  it("refuses a checkout with another event history before any fence or write (ADR-0672)", async () => {
    const f = await movedNode();
    try {
      // The argo shape: each checkout recorded its own history for the same project.
      await recordCheckoutEvent(f.previous);
      await recordCheckoutEvent(f.previous);
      await recordCheckoutEvent(f.next);
      const before = await f.snapshot();
      const move = await inspectNodeRepositoryRootMove(f.config, f.plan);
      expect(move).toMatchObject({
        status: "refused",
        reason: "node_root_move_store_diverged",
        stores: { source: { eventCount: 2 }, target: { eventCount: 1 } },
      });
      if (move.status !== "refused" || move.reason !== "node_root_move_store_diverged")
        throw new Error("not refused");
      expect(move.stores.target.genesisEventId).not.toBe(move.stores.source.genesisEventId);
      expect(await f.snapshot()).toEqual(before);
      expect(await readdir(resolve(f.config, ".."))).toEqual(["config.json"]);
      expect(frozenScopes(f.previous)).toBe(0);
      expect(f.running()?.root).toBe(f.previous);
    } finally {
      f.close();
    }
  });

  it("refuses again at apply when the new checkout's history diverged after planning", async () => {
    const f = await movedNode();
    try {
      await recordCheckoutEvent(f.previous);
      const move = await inspectNodeRepositoryRootMove(f.config, f.plan);
      if (move.status !== "move") throw new Error(`The move was refused: ${move.reason}`);
      expect(move.stage.targetStore).toBe("absent");
      await recordCheckoutEvent(f.next);
      const before = await f.snapshot();
      await expect(
        prepareNodeRepositoryRootMove(f.config, f.plan, move.stage),
      ).rejects.toMatchObject({ code: "node_root_move_store_diverged" });
      expect(await f.snapshot()).toEqual(before);
      expect(await readdir(resolve(f.config, ".."))).toEqual(["config.json"]);
      expect(frozenScopes(f.previous)).toBe(0);
      expect(f.running()?.root).toBe(f.previous);
    } finally {
      f.close();
    }
  });

  it("moves into a checkout whose history is a prefix of the registered one", async () => {
    const f = await movedNode();
    try {
      await recordCheckoutEvent(f.previous);
      // A copy of the registered checkout's history; the admission store stays its own.
      await cp(resolve(f.previous, ".lervo/data"), resolve(f.next, ".lervo/data"), {
        recursive: true,
        filter: (path) => !path.includes("node-work-admission.sqlite"),
      });
      await mkdir(resolve(f.next, ".lervo/state"), { recursive: true });
      await recordCheckoutEvent(f.previous);
      const inspected = await inspectNodeRepositoryRootMove(f.config, f.plan);
      expect(inspected).toMatchObject({ status: "move", stage: { targetStore: "compatible" } });
      const move = await prepared(f);
      try {
        await expect(
          applyNodeFleetOnboarding({
            plan: f.plan,
            configPath: f.config,
            homeDirectory: f.home,
            configurationSource: move.configurationSource,
            ports: f.ports(),
          }),
        ).resolves.toMatchObject({ registry: { change: "moved" } });
      } finally {
        await move.cleanup();
      }
      expect(f.running()?.root).toBe(f.next);
    } finally {
      f.close();
    }
  });

  it("refuses a move that does not come with its prepared configuration", async () => {
    const f = await movedNode();
    try {
      const before = await f.snapshot();
      await expect(
        applyNodeFleetOnboarding({
          plan: f.plan,
          configPath: f.config,
          homeDirectory: f.home,
          ports: f.ports(),
        }),
      ).rejects.toMatchObject({ code: "node_fleet_move_config_required" });
      expect(await f.snapshot()).toEqual(before);
      expect(f.running()?.root).toBe(f.previous);
    } finally {
      f.close();
    }
  });

  it("refuses a configuration that changed after the move was planned", async () => {
    const f = await movedNode();
    try {
      const move = await inspectNodeRepositoryRootMove(f.config, f.plan);
      if (move.status !== "move") throw new Error(`The move was refused: ${move.reason}`);
      const edited = (await readFile(f.config, "utf8")).replace("node:argo", "node:argo-edited");
      await writeFile(f.config, edited, { mode: 0o600 });
      await expect(
        prepareNodeRepositoryRootMove(f.config, f.plan, move.stage),
      ).rejects.toMatchObject({
        code: "node_repository_root_move_plan_stale",
      });
      expect(await readdir(resolve(f.config, ".."))).toEqual(["config.json"]);
    } finally {
      f.close();
    }
  });

  it("restores the old checkout's Node when the moved Node does not start", async () => {
    const f = await movedNode();
    try {
      const before = await f.snapshot();
      const move = await prepared(f);
      f.failure.startAt = f.next;
      try {
        await expect(
          applyNodeFleetOnboarding({
            plan: f.plan,
            configPath: f.config,
            homeDirectory: f.home,
            configurationSource: move.configurationSource,
            ports: f.ports(),
          }),
        ).rejects.toMatchObject({ code: "service_upgrade_failed" });
      } finally {
        await move.cleanup();
      }
      expect(await f.snapshot()).toEqual(before);
      expect(f.running()?.root).toBe(f.previous);
    } finally {
      f.close();
    }
  });

  it("carries the configuration back when the moved Node never becomes ready", async () => {
    const f = await movedNode();
    try {
      const before = await f.snapshot();
      const move = await prepared(f);
      try {
        await expect(
          applyNodeFleetOnboarding({
            plan: f.plan,
            configPath: f.config,
            homeDirectory: f.home,
            configurationSource: move.configurationSource,
            ports: f.ports(false),
          }),
        ).rejects.toMatchObject({ code: "node_fleet_readiness_timeout" });
      } finally {
        await move.cleanup();
      }
      expect(await f.snapshot()).toEqual(before);
      expect(f.running()?.root).toBe(f.previous);
    } finally {
      f.close();
    }
  });

  it("carries the configuration back when the fleet registry cannot record the move", async () => {
    const f = await movedNode();
    try {
      const before = await f.snapshot();
      const move = await prepared(f);
      // Another registry writer holds the lock, so registration fails after readiness.
      await writeFile(`${f.registry}.lock`, "", { mode: 0o600 });
      try {
        await expect(
          applyNodeFleetOnboarding({
            plan: f.plan,
            configPath: f.config,
            homeDirectory: f.home,
            configurationSource: move.configurationSource,
            ports: f.ports(),
          }),
        ).rejects.toMatchObject({ code: "node_fleet_registry_apply_failed" });
      } finally {
        await move.cleanup();
        await rm(`${f.registry}.lock`, { force: true });
      }
      expect(await f.snapshot()).toEqual(before);
      expect(f.running()?.root).toBe(f.previous);
    } finally {
      f.close();
    }
  });
});
