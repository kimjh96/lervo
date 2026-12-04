import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  calculateNodeFleetServiceInstanceId,
  nodeFleetServiceIdentity,
} from "@lervo/repository-registry";
import { afterEach, expect, it } from "vitest";

import { nodeReaderIdentity } from "../src/deployment-identity.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function registry(value: unknown): Promise<string> {
  const directory = await mkdtemp(resolve(tmpdir(), "lervo-node-identity-"));
  directories.push(directory);
  const path = resolve(directory, "node-fleet.json");
  await writeFile(path, typeof value === "string" ? value : JSON.stringify(value), {
    mode: 0o600,
  });
  return path;
}

const projectId = "prj_node_identity_01";
const repositoryIdentityHash = `sha256:${"7".repeat(64)}`;

function instance() {
  const nodeId = "node_identity_runtime_01";
  const serviceInstanceId = calculateNodeFleetServiceInstanceId({
    projectId,
    repositoryIdentityHash,
    nodeId,
  });
  return {
    serviceInstanceId,
    projectId,
    repositoryIdentityHash,
    repositoryRoot: "/repositories/identity",
    nodeId,
    destinationId: "hub:registered-label",
    runtimeVersion: "0.80.0",
    serviceManager: "launchd" as const,
    serviceIdentity: nodeFleetServiceIdentity("launchd", serviceInstanceId),
    healthPath: "/repositories/identity/.lervo/state/node-runtime-health.json",
    registeredAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

it("labels the reader identity with the registry entry's destination, found by project (ADR-0694)", async () => {
  const registryPath = await registry({
    schemaVersion: 1,
    kind: "lervo_node_fleet_registry",
    instances: [instance()],
  });
  await expect(
    nodeReaderIdentity({ projectId, repositoryIdentityHash, registryPath }),
  ).resolves.toEqual({ projectId, repositoryIdentityHash, destinationId: "hub:registered-label" });
});

it("leaves the identity out without an entry for the project", async () => {
  const registryPath = await registry({
    schemaVersion: 1,
    kind: "lervo_node_fleet_registry",
    instances: [],
  });
  await expect(
    nodeReaderIdentity({ projectId, repositoryIdentityHash, registryPath }),
  ).resolves.toBeUndefined();
});

it("leaves the identity out when the registry cannot be read", async () => {
  await expect(
    nodeReaderIdentity({ projectId, repositoryIdentityHash, registryPath: await registry("{") }),
  ).resolves.toBeUndefined();
  await expect(
    nodeReaderIdentity({
      projectId,
      repositoryIdentityHash,
      registryPath: resolve(tmpdir(), "lervo-node-identity-missing", "node-fleet.json"),
    }),
  ).resolves.toBeUndefined();
});
