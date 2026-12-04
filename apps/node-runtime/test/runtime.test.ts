import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { createEventWriterActivationId } from "@lervo/project";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  SQLiteNodeWorkAdmission,
  nodeWorkAdmissionDatabasePath,
  nodeWorkAdmissionScope,
} from "@lervo/node-work-admission";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  NODE_RUNTIME_HEALTH_FILE,
  loadNodeRuntimeConfig,
  openNodeRuntime,
  readNodeRuntimeHealthSnapshot,
  runNodeRuntimeCli,
  type NodeRuntimeDeployment,
  type NodeRuntimeHealthSnapshot,
} from "../src/index.js";
import {
  nodeRuntimeFixture,
  nodeRuntimeHubIdentityHash,
  nodeRuntimeToken,
  removeTemporaryRoots,
  temporaryRoot,
} from "./fixture.js";

const deployments: NodeRuntimeDeployment[] = [];
const stateDirectories: string[] = [];

// The Node reads the host continuity policy and the Node registry from the user state directory;
// each test gets an empty one, so no real Lervo state is read.
beforeEach(async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "lervo-node-runtime-state-"));
  stateDirectories.push(directory);
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", directory);
});

afterEach(async () => {
  await Promise.all(deployments.splice(0).map((deployment) => deployment.close()));
  vi.unstubAllEnvs();
  await Promise.all(
    stateDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
  await removeTemporaryRoots();
});

async function health(repositoryRoot: string): Promise<NodeRuntimeHealthSnapshot | null> {
  try {
    return readNodeRuntimeHealthSnapshot(
      JSON.parse(
        await readFile(resolve(repositoryRoot, ".lervo/state", NODE_RUNTIME_HEALTH_FILE), "utf8"),
      ),
    );
  } catch {
    return null;
  }
}

async function ready(repositoryRoot: string): Promise<NodeRuntimeHealthSnapshot> {
  await vi.waitFor(async () => expect((await health(repositoryRoot))?.status).toBe("ready"), {
    timeout: 10_000,
    interval: 25,
  });
  return (await health(repositoryRoot))!;
}

describe("installed Node runtime without a Hub (ADR-0694)", () => {
  it("registers an exact live work-admission session until shutdown", async () => {
    const root = await temporaryRoot();
    const fixture = await nodeRuntimeFixture(root);
    const source = await readFile(fixture.configPath, "utf8");
    const deployment = await openNodeRuntime(await loadNodeRuntimeConfig(fixture.configPath), {
      runtimeConfigPath: fixture.configPath,
      runtimeConfigDigest: `sha256:${createHash("sha256").update(source).digest("hex")}`,
    });
    deployments.push(deployment);
    const manager = await SQLiteNodeWorkAdmission.open({
      path: nodeWorkAdmissionDatabasePath(fixture.repositoryRoot),
    });
    try {
      const scope = nodeWorkAdmissionScope(fixture.configPath);
      const configDigest = `sha256:${createHash("sha256").update(source).digest("hex")}`;
      const result = manager.tryFreeze({ scope, configDigest });
      if (result.status !== "frozen")
        throw new Error("The live Node did not register its session.");
      expect(manager.unfreeze(result.freeze)).toBe(true);
      await deployment.close();
      expect(manager.tryFreeze({ scope, configDigest })).toEqual({
        status: "busy",
        reason: "session_missing",
      });
    } finally {
      manager.close();
    }
  });

  it.each([2, 3] as const)(
    "opens its persistent writer at the selected repository version %i",
    async (version) => {
      const root = await temporaryRoot();
      const fixture = await nodeRuntimeFixture(root);
      const path = resolve(fixture.repositoryRoot, ".lervo/data/event-contract.json");
      const coordinate = JSON.parse(await readFile(path, "utf8"));
      if (version === 3) {
        coordinate.schemaVersion = 2;
        coordinate.selectedEventSchemaVersion = 3;
        for (const reader of coordinate.activationEvidence.readers)
          reader.capabilities.readableEventSchemaVersions = [1, 2, 3];
        coordinate.activationEvidence.activationId = createEventWriterActivationId({
          projectId: coordinate.projectId,
          observedAt: coordinate.activationEvidence.observedAt,
          configurationHash: coordinate.activationEvidence.configurationHash,
          readers: coordinate.activationEvidence.readers,
          targetEventSchemaVersion: 3,
        });
        await writeFile(path, JSON.stringify(coordinate));
      }
      const opened = vi.spyOn(SQLiteEventStore, "open");
      try {
        const deployment = await openNodeRuntime(await loadNodeRuntimeConfig(fixture.configPath));
        deployments.push(deployment);
        const selected = opened.mock.calls.filter(([input]) => input.path === fixture.databasePath);
        expect(selected.length).toBeGreaterThanOrEqual(2);
        expect(selected.every(([input]) => input.writableEventSchemaVersion === version)).toBe(
          true,
        );
      } finally {
        opened.mockRestore();
      }
    },
  );
  it("reaches ready once its local loop has started, with the Hub components disabled", async () => {
    const root = await temporaryRoot();
    const fixture = await nodeRuntimeFixture(root);
    const deployment = await openNodeRuntime(await loadNodeRuntimeConfig(fixture.configPath));
    deployments.push(deployment);
    expect(await health(fixture.repositoryRoot)).toMatchObject({
      status: "starting",
      sync: { status: "pending" },
    });
    await deployment.start();
    expect(await ready(fixture.repositoryRoot)).toMatchObject({
      status: "ready",
      sync: { status: "ready" },
      workstreamReplication: { status: "disabled" },
      workspaceCoordination: { status: "disabled" },
      remoteControl: { status: "disabled" },
    });
    // No registry entry names this project, so the reader identity is left out.
    expect((await health(fixture.repositoryRoot))?.eventReaderIdentity).toBeUndefined();
    await expect(deployment.close()).resolves.toEqual({ status: "stopped" });
  });

  it("starts with an old project that disables Hub sync", async () => {
    const root = await temporaryRoot();
    const fixture = await nodeRuntimeFixture(root, { hubSyncEnabled: false });
    const deployment = await openNodeRuntime(await loadNodeRuntimeConfig(fixture.configPath));
    deployments.push(deployment);
    await deployment.start();
    expect((await ready(fixture.repositoryRoot)).sync).toEqual({ status: "ready" });
  });

  it("runs a configuration that still holds the Hub blocks, warns once, sends the old Hub nothing, and stops from SIGTERM", async () => {
    // ADR-0694 proof P3: the old Hub block points at a server this test runs.
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(`${request.method} ${request.url}`);
      response.writeHead(503).end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const hubBaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    try {
      const root = await temporaryRoot();
      const fixture = await nodeRuntimeFixture(root, { legacyHub: true, hubBaseUrl });
      const signals = new EventEmitter();
      const stdout: string[] = [];
      const stderr: string[] = [];
      const running = runNodeRuntimeCli(["--config", fixture.configPath], {
        cwd: root,
        signals,
        stdout: (message) => stdout.push(message),
        stderr: (message) => stderr.push(message),
      });
      await ready(fixture.repositoryRoot);
      // Longer than the old block's 100 ms poll and retry intervals.
      await new Promise((settle) => setTimeout(settle, 300));
      signals.emit("SIGTERM");
      expect(await running).toBe(0);
      expect(requests).toEqual([]);
      expect(stdout).toEqual(["Lervo Node started.\n"]);
      expect(stderr).toHaveLength(1);
      expect(stderr[0]).toMatch(
        /^Lervo Node warning: \{"code":"node_config_hub_ignored","keys":\["hub","sync"\]\} /u,
      );
      const output = [...stdout, ...stderr].join("");
      for (const value of [root, hubBaseUrl, nodeRuntimeHubIdentityHash, nodeRuntimeToken])
        expect(output).not.toContain(value);
    } finally {
      server.close();
    }
  });

  it("stops from SIGTERM without printing repository, identity, or token", async () => {
    const root = await temporaryRoot();
    const fixture = await nodeRuntimeFixture(root);
    const signals = new EventEmitter();
    const stdout: string[] = [];
    const stderr: string[] = [];
    const running = runNodeRuntimeCli(["--config", fixture.configPath], {
      cwd: root,
      signals,
      stdout: (message) => stdout.push(message),
      stderr: (message) => stderr.push(message),
    });
    await ready(fixture.repositoryRoot);
    signals.emit("SIGTERM");
    expect({ code: await running, stderr }).toEqual({ code: 0, stderr: [] });
    expect(stdout).toEqual(["Lervo Node started.\n"]);
    expect(stdout.join("")).not.toContain(root);
  });

  it("checks a configuration without any token or network work", async () => {
    const root = await temporaryRoot();
    const fixture = await nodeRuntimeFixture(root);
    const stdout: string[] = [];
    const stderr: string[] = [];
    await expect(
      runNodeRuntimeCli(["--check-config", fixture.configPath], {
        cwd: root,
        stdout: (message) => stdout.push(message),
        stderr: (message) => stderr.push(message),
      }),
    ).resolves.toBe(0);
    expect(stdout).toEqual(["Lervo Node configuration preflight passed.\n"]);
    expect(stderr).toEqual([]);
  });

  it("keeps unsent outbox rows an earlier release queued for the Hub, unread", async () => {
    const root = await temporaryRoot();
    const fixture = await nodeRuntimeFixture(root, { legacyHub: true });
    const deployment = await openNodeRuntime(await loadNodeRuntimeConfig(fixture.configPath));
    deployments.push(deployment);
    await deployment.start();
    await ready(fixture.repositoryRoot);
    await deployment.close();
    const store = await SQLiteEventStore.open({
      path: fixture.databasePath,
      projectId: "prj_node_runtime_01",
    });
    try {
      expect(store.listOutbox({ status: "pending" })).toHaveLength(1);
    } finally {
      store.close();
    }
  });
});
