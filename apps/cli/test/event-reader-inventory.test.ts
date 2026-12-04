import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { createEventReaderCapabilities } from "@lervo/event-contract";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import { registerNodeFleetInstance } from "@lervo/repository-registry";

import { collectEventReaderActivationEvidence } from "../src/event-reader-inventory.js";
import {
  observeAbsentRepositoryNode,
  type DistributedReaderInventorySource,
} from "../src/event-reader-inventory-source.js";

const roots: string[] = [];
const observedAt = "2026-09-01T09:00:00.000Z";
const repositoryIdentityHash = `sha256:${"a".repeat(64)}`;

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(hubSyncEnabled = true): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-reader-inventory-"));
  roots.push(root);
  await applyInitPlan(
    await createInitPlan({
      root,
      projectId: "prj_inventory01",
      now: new Date("2026-09-01T08:00:00.000Z"),
    }),
  );
  const manifestPath = resolve(root, ".lervo/project.yaml");
  const manifest = await readFile(manifestPath, "utf8");
  await writeFile(
    manifestPath,
    manifest.replace("hubSyncEnabled: false", `hubSyncEnabled: ${hubSyncEnabled}`),
  );
  return root;
}

function source(root: string): DistributedReaderInventorySource {
  return {
    projectId: "prj_inventory01",
    repositoryRoot: root,
    repositoryIdentityHash,
    registration: {
      serviceInstanceId: "nfi_1234567890abcdef12345678",
      projectId: "prj_inventory01",
      repositoryIdentityHash,
      repositoryRoot: root,
      nodeId: "node_inventory01",
      destinationId: "hub:inventory",
      runtimeVersion: "0.8.2",
      serviceManager: "launchd",
      serviceIdentity: "com.lervo.node.1234567890abcdef12345678",
      healthPath: resolve(root, ".lervo/state/node-runtime-health.json"),
      registeredAt: "2026-09-01T08:00:00.000Z",
      updatedAt: "2026-09-01T08:00:00.000Z",
    },
    healthPath: resolve(root, ".lervo/state/node-runtime-health.json"),
    nodeConfig: {
      schemaVersion: 1,
      repositoryRoot: root,
    },
    inventoryHash: `sha256:${"c".repeat(64)}`,
  };
}

function health(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    status: "ready",
    processId: 1234,
    startedAt: "2026-09-01T08:59:00.000Z",
    updatedAt: observedAt,
    eventReader: createEventReaderCapabilities(),
    eventReaderIdentity: {
      projectId: "prj_inventory01",
      repositoryIdentityHash,
      destinationId: "hub:inventory",
    },
    sync: { status: "ready" },
    workstreamReplication: { status: "ready" },
    workspaceCoordination: { status: "disabled" },
    remoteControl: { status: "disabled" },
    ...overrides,
  };
}

function ports(root: string, healthValue: unknown = health()) {
  return {
    observeAbsence: async () => null,
    resolveSource: async () => source(root),
    readHealth: async () => healthValue,
    now: () => new Date(observedAt),
    processRunning: async () => true,
  };
}

describe("distributed event reader inventory", () => {
  it.each([true, false])(
    "composes exact local and registered Node evidence, hubSyncEnabled %s (ADR-0694)",
    async (hubSyncEnabled) => {
      const root = await repository(hubSyncEnabled);
      const evidence = await collectEventReaderActivationEvidence({
        repositoryRoot: root,
        ports: ports(root),
      });
      expect(evidence).toMatchObject({
        schemaVersion: 2,
        authority: {
          kind: "repository_node_fleet_v1",
          repositoryIdentityHash,
          inventoryHash: `sha256:${"c".repeat(64)}`,
        },
        readers: [
          { readerKind: "local", peerIdentityHash: null },
          { readerKind: "node", peerIdentityHash: expect.stringMatching(/^sha256:/) },
        ],
      });
      // No Hub reads the repository any more.
      expect(evidence.readers).toHaveLength(2);
    },
  );

  it.each([true, false])(
    "checks a Node the registry holds, whatever hubSyncEnabled says (%s)",
    async (hubSyncEnabled) => {
      const root = await repository(true);
      const registryPath = resolve(root, "state", "node-fleet.json");
      await registerNodeFleetInstance({
        registryPath,
        repositoryRoot: root,
        nodeId: "node_inventory01",
        destinationId: "hub:inventory",
        runtimeVersion: "0.8.2",
        serviceManager: "launchd",
      });
      const manifestPath = resolve(root, ".lervo/project.yaml");
      await writeFile(
        manifestPath,
        (await readFile(manifestPath, "utf8")).replace(
          "hubSyncEnabled: true",
          `hubSyncEnabled: ${hubSyncEnabled}`,
        ),
      );
      let resolved = 0;
      const evidence = await collectEventReaderActivationEvidence({
        repositoryRoot: root,
        registryPath,
        ports: {
          ...ports(root),
          observeAbsence: observeAbsentRepositoryNode,
          resolveSource: async () => {
            resolved += 1;
            return source(root);
          },
        },
      });
      expect(resolved).toBe(1);
      expect(evidence.readers.map((reader) => reader.readerKind)).toEqual(["local", "node"]);
    },
  );

  it("refuses when the Node registry cannot be read", async () => {
    const root = await repository(false);
    const registryPath = resolve(root, "state", "node-fleet.json");
    await mkdir(resolve(registryPath, ".."), { recursive: true, mode: 0o700 });
    await writeFile(registryPath, "{", { mode: 0o600 });
    await expect(
      collectEventReaderActivationEvidence({
        repositoryRoot: root,
        registryPath,
        ports: { ...ports(root), observeAbsence: observeAbsentRepositoryNode },
      }),
    ).rejects.toMatchObject({ code: "reader_inventory_fleet_unavailable" });
  });

  it.each([true, false])(
    "proves a Node-less repository has only the local reader, hubSyncEnabled %s",
    async (hubSyncEnabled) => {
      const root = await repository(hubSyncEnabled);
      const registryPath = resolve(root, "node-fleet.json");
      const absent = await collectEventReaderActivationEvidence({
        repositoryRoot: root,
        registryPath,
        ports: { ...ports(root), observeAbsence: observeAbsentRepositoryNode },
      });
      expect(absent).toMatchObject({
        schemaVersion: 2,
        authority: {
          kind: "repository_node_absent_v1",
          repositoryIdentityHash: expect.stringMatching(/^sha256:/),
        },
        readers: [
          { readerId: "reader_local_runtime", readerKind: "local", peerIdentityHash: null },
        ],
      });
      expect(absent.readers).toHaveLength(1);
    },
  );

  it("judges a settled Node by its process, a starting one by its heartbeat age", async () => {
    const root = await repository();
    // ADR-0602: an idle settled Node writes nothing for hours; its live process keeps it current.
    const idle = health({ updatedAt: "2026-09-01T08:00:00.000Z" });
    await expect(
      collectEventReaderActivationEvidence({ repositoryRoot: root, ports: ports(root, idle) }),
    ).resolves.toMatchObject({ schemaVersion: 2 });
    await expect(
      collectEventReaderActivationEvidence({
        repositoryRoot: root,
        ports: { ...ports(root, idle), processRunning: async () => false },
      }),
    ).rejects.toMatchObject({ code: "reader_inventory_node_health_stale" });
    await expect(
      collectEventReaderActivationEvidence({
        repositoryRoot: root,
        ports: ports(root, health({ status: "starting", updatedAt: "2026-09-01T08:00:00.000Z" })),
      }),
    ).rejects.toMatchObject({ code: "reader_inventory_node_health_stale" });
  });

  it("fails closed on identity-mismatched Node capability evidence", async () => {
    const root = await repository();
    await expect(
      collectEventReaderActivationEvidence({
        repositoryRoot: root,
        ports: ports(
          root,
          health({
            eventReaderIdentity: {
              projectId: "prj_inventory01",
              repositoryIdentityHash,
              destinationId: "hub:other",
            },
          }),
        ),
      }),
    ).rejects.toMatchObject({ code: "reader_inventory_node_identity_mismatch" });
  });

  it("maps missing and malformed Node health files to the typed unavailable failure", async () => {
    const root = await repository();
    const { readHealth: _readHealth, ...currentPorts } = ports(root);
    await expect(
      collectEventReaderActivationEvidence({ repositoryRoot: root, ports: currentPorts }),
    ).rejects.toMatchObject({ code: "reader_inventory_node_health_unavailable" });

    const healthPath = source(root).healthPath;
    await mkdir(resolve(healthPath, ".."), { recursive: true });
    await writeFile(healthPath, "{", { mode: 0o600 });
    await expect(
      collectEventReaderActivationEvidence({ repositoryRoot: root, ports: currentPorts }),
    ).rejects.toMatchObject({ code: "reader_inventory_node_health_unavailable" });
  });
});
