import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  SQLiteNodeWorkAdmission,
  nodeWorkAdmissionDatabasePath,
  nodeWorkAdmissionScope,
  type NodeWorkSession,
} from "@lervo/node-work-admission";
import { recordEffectNotice } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import {
  createNodeFleetOnboardingPlan,
  listNodeFleetInstances,
  registerRepository,
  repositoryRegistryPathBesideNodeFleet,
  unregisterRepository,
} from "@lervo/repository-registry";

import { applyNodeFleetOnboarding } from "../src/node-fleet-apply.js";
import type { NodeHistoryMoveSubject } from "../src/node-history-move-plan.js";
import { inspectNodeRepositoryRootMove } from "../src/node-repository-root-move.js";
import { appendRecords, initializeCheckout } from "./node-root-move-store-fixture.js";

const sha256 = (bytes: string | Uint8Array): string =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

const projectId = "prj_argo12345678";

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

/** One stored artifact in the old checkout, named by a record there as ADR-0658 would see it. */
async function storeReferencedArtifact(root: string): Promise<string> {
  const storage = await openProjectStorage(root);
  try {
    const stored = await storage.artifacts.put("argo history artifact");
    storage.events.append({
      eventId: "evt_history_artifact_0",
      projectId,
      runId: "run_history_artifact_0",
      sessionId: "ses_history_artifact_0",
      type: "run.requested",
      occurredAt: "2026-11-29T00:00:00.000Z",
      actor: { kind: "user" },
      schemaVersion: 1,
      policyVersion: `sha256:${"a".repeat(64)}`,
      payload: { requestDigest: stored.contentHash, role: "developer", risk: "low" },
    });
    return stored.contentHash.slice("sha256:".length);
  } finally {
    await storage.close();
  }
}

/**
 * The argo shape before the history move: a Node registered and running at `previous` with the
 * project's long chain, while the owner works in `next`, which started a short chain of its own.
 * The fake launchd registers a started Node's work admission session in the store of the root
 * its configuration names, and calls `onStart` with that root.
 */
export async function historyMoveNode(roots: string[]) {
  const parent = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-node-history-move-")));
  roots.push(parent);
  const previous = resolve(parent, "orca/argo");
  const next = resolve(parent, "Lervo/argo");
  const home = resolve(parent, "home");
  const registry = resolve(parent, "state/node-fleet.json");
  await mkdir(previous, { recursive: true });
  await mkdir(next, { recursive: true });
  await initializeCheckout(previous, projectId);
  await initializeCheckout(next, projectId);
  const manifest = resolve(previous, ".lervo/project.yaml");
  await writeFile(
    manifest,
    (await readFile(manifest, "utf8")).replace("hubSyncEnabled: false", "hubSyncEnabled: true"),
  );
  await copyFile(manifest, resolve(next, ".lervo/project.yaml"));
  const artifact = await storeReferencedArtifact(previous);
  await appendRecords(previous, "orca_history", 40);
  await appendRecords(next, "lervo_separate", 3);
  await recordEffectNotice(previous, {
    noticeId: "notice_before_move",
    occurredAt: "2026-11-29T00:00:00.000Z",
    effect: "replica_backup",
    targets: ["plan_before_move"],
    reason: "A notice the old checkout recorded before the move.",
    crossCheck: { reviewers: ["post_apply_verification"], verdict: "verified" },
    undo: "lervo repository holds",
  });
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
  const hooks = {
    failStartAt: null as string | null,
    onStop: async (): Promise<void> => undefined,
    onStart: async (_root: string): Promise<void> => undefined,
  };
  let running: { root: string; store: SQLiteNodeWorkAdmission; session: NodeWorkSession } | null =
    null;
  const start = async (): Promise<boolean> => {
    const bytes = await readFile(config, "utf8");
    const root = (JSON.parse(bytes) as { repositoryRoot: string }).repositoryRoot;
    if (hooks.failStartAt === root) return false;
    await hooks.onStart(root);
    const store = await SQLiteNodeWorkAdmission.open({ path: nodeWorkAdmissionDatabasePath(root) });
    running = {
      root,
      store,
      session: store.registerSession({ scope, configDigest: sha256(bytes) }),
    };
    return true;
  };
  const stop = async () => {
    if (running === null) return;
    running.store.unregisterSession(running.session);
    running.store.close();
    running = null;
    await hooks.onStop();
  };
  const serviceOptions = {
    platform: "darwin" as const,
    uid: 501,
    homeDirectory: home,
    wait: async () => undefined,
    runCommand: async (_command: string, args: string[]) => {
      if (args[0] === "bootstrap" && !(await start())) return { exitCode: 0 };
      if (args[0] === "bootout") await stop();
      if (args[0] === "print")
        return running === null
          ? { exitCode: 1, stdout: "" }
          : { exitCode: 0, stdout: "\tstate = running\n" };
      return { exitCode: 0 };
    },
  };
  let reads = 0;
  const healthReads: string[] = [];
  const ports = (readyAtNext = true) => ({
    executablePath: executable,
    serviceOptions,
    wait: async () => undefined,
    processRunning: async () => false,
    readHealth: async (path: string) => {
      healthReads.push(path);
      if (!readyAtNext && path.startsWith(next)) throw new Error("no health yet");
      return health(
        new Date(Date.now() + 1_000).toISOString(),
        new Date(Date.now() + ++reads * 1_000).toISOString(),
      );
    },
  });
  const coordinates = {
    registryPath: registry,
    nodeId: "node_argo_macbook",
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
  const repositories = repositoryRegistryPathBesideNodeFleet(registry);
  const [registration] = await listNodeFleetInstances(registry);
  await unregisterRepository({ registryPath: repositories, projectId: registration!.projectId });
  await registerRepository({ registryPath: repositories, repositoryRoot: next });
  const subject = async (nodeReady = true): Promise<NodeHistoryMoveSubject> => {
    const plan = await createNodeFleetOnboardingPlan({ ...coordinates, repositoryRoot: next });
    const move = await inspectNodeRepositoryRootMove(config, plan, "carried");
    return {
      plan,
      configPath: config,
      nodeReady,
      stage: {
        disposition: move.kind === "ready" ? "safe_apply" : "blocked",
        registered: true,
        planId: plan.planId,
        runtimeVersion: { current: "0.31.0", desired: "0.31.0" },
        runtimeBuildHash: null,
        configPathDigest: sha256(config),
        serviceTargetHash: plan.service.targetContentHash,
        reason: move.kind === "ready" ? "node_repository_root_moved" : move.reason,
        ...(move.kind === "ready" ? { repositoryRootMove: move.stage } : {}),
      },
    };
  };
  const servicePath = (await subject()).plan.service.targetPath;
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
    artifact,
    hooks,
    healthReads,
    ports,
    subject,
    snapshot,
    running: () => running,
    close: stop,
  };
}

export type HistoryMoveFixture = Awaited<ReturnType<typeof historyMoveNode>>;
