import {
  canonicalJson,
  createEventReaderCapabilities,
  readEventReaderCapabilities,
} from "@lervo/event-contract";
import {
  calculateNodeRuntimeReaderIdentityHash,
  readNodeRuntimeHealthSnapshot,
  type NodeRuntimeHealthSnapshot,
} from "@lervo/node-runtime";
import { readOwnerOnlyText } from "@lervo/runtime-security";
import type { EventWriterActivationEvidence } from "@lervo/schemas";

import {
  observeAbsentRepositoryNode,
  resolveDistributedReaderInventorySource,
  type AbsentRepositoryNodeObservation,
  type DistributedReaderInventorySource,
} from "./event-reader-inventory-source.js";
import {
  nodeHealthSnapshotCurrent,
  type NodeHealthProcessRunning,
} from "./node-health-liveness.js";

const maximumHealthBytes = 128 * 1024;
const maximumClockLeadMs = 5_000;

export type EventReaderInventoryErrorCode =
  | "reader_inventory_node_health_unavailable"
  | "reader_inventory_node_health_stale"
  | "reader_inventory_node_identity_mismatch";

export class EventReaderInventoryError extends Error {
  constructor(
    readonly code: EventReaderInventoryErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "EventReaderInventoryError";
  }
}

export interface EventReaderInventoryPorts {
  observeAbsence(input: {
    repositoryRoot: string;
    registryPath?: string;
  }): Promise<AbsentRepositoryNodeObservation | null>;
  resolveSource(input: {
    repositoryRoot: string;
    registryPath?: string;
    homeDirectory?: string;
  }): Promise<DistributedReaderInventorySource>;
  readHealth(path: string): Promise<unknown>;
  now(): Date;
  /** Whether the process that wrote a settled snapshot still runs; replaced only in tests. */
  processRunning?: NodeHealthProcessRunning;
}

function fail(code: EventReaderInventoryErrorCode, message: string, cause?: unknown): never {
  throw new EventReaderInventoryError(code, message, cause === undefined ? {} : { cause });
}

async function readHealth(path: string): Promise<unknown> {
  return JSON.parse(await readOwnerOnlyText(path, maximumHealthBytes));
}

const defaultPorts: EventReaderInventoryPorts = {
  observeAbsence: observeAbsentRepositoryNode,
  resolveSource: resolveDistributedReaderInventorySource,
  readHealth,
  now: () => new Date(),
};

async function assertCurrentNodeHealth(
  value: unknown,
  source: DistributedReaderInventorySource,
  now: Date,
  processRunning: NodeHealthProcessRunning | undefined,
): Promise<NodeRuntimeHealthSnapshot> {
  let health: NodeRuntimeHealthSnapshot;
  try {
    health = readNodeRuntimeHealthSnapshot(value);
  } catch (error) {
    fail(
      "reader_inventory_node_health_unavailable",
      "The configured Node reader health snapshot is unavailable or invalid.",
      error,
    );
  }
  // A snapshot written ahead of this clock is refused; past that, the shared liveness rule.
  if (
    Date.parse(health.updatedAt) - now.getTime() > maximumClockLeadMs ||
    !(await nodeHealthSnapshotCurrent(health, now, processRunning))
  ) {
    fail(
      "reader_inventory_node_health_stale",
      "The configured Node reader health snapshot is not current.",
    );
  }
  const expectedIdentity = {
    projectId: source.projectId,
    repositoryIdentityHash: source.repositoryIdentityHash,
    destinationId: source.registration.destinationId,
  };
  if (
    health.eventReaderIdentity === undefined ||
    canonicalJson(health.eventReaderIdentity) !== canonicalJson(expectedIdentity)
  ) {
    fail(
      "reader_inventory_node_identity_mismatch",
      "The Node reader health identity does not match the authoritative fleet registration.",
    );
  }
  if (health.eventReader === undefined) {
    fail(
      "reader_inventory_node_health_unavailable",
      "The configured Node does not advertise event-reader capabilities.",
    );
  }
  try {
    readEventReaderCapabilities(health.eventReader);
  } catch (error) {
    fail(
      "reader_inventory_node_health_unavailable",
      "The configured Node event-reader capability is invalid.",
      error,
    );
  }
  return health;
}

function readerId(kind: "node", identityHash: string): string {
  return `reader_${kind}_${identityHash.slice("sha256:".length, "sha256:".length + 24)}`;
}

export async function collectEventReaderActivationEvidence(input: {
  repositoryRoot: string;
  registryPath?: string;
  ports?: Partial<EventReaderInventoryPorts>;
}): Promise<EventWriterActivationEvidence> {
  const ports = { ...defaultPorts, ...input.ports };
  // ADR-0694: the Node registry alone decides whether a Node reads this repository, whatever the
  // project's `hubSyncEnabled` says; no Hub reads it.
  const absent = await ports.observeAbsence({
    repositoryRoot: input.repositoryRoot,
    ...(input.registryPath === undefined ? {} : { registryPath: input.registryPath }),
  });
  if (absent !== null)
    return {
      schemaVersion: 2,
      projectId: absent.projectId,
      observedAt: ports.now().toISOString(),
      authority: {
        kind: "repository_node_absent_v1",
        repositoryIdentityHash: absent.repositoryIdentityHash,
        inventoryHash: absent.inventoryHash,
      },
      readers: [
        {
          readerId: "reader_local_runtime",
          readerKind: "local",
          peerIdentityHash: null,
          capabilities: createEventReaderCapabilities(),
        },
      ],
    };
  const source = await ports.resolveSource({
    repositoryRoot: input.repositoryRoot,
    ...(input.registryPath === undefined ? {} : { registryPath: input.registryPath }),
  });
  const now = ports.now();
  let healthValue: unknown;
  try {
    healthValue = await ports.readHealth(source.healthPath);
  } catch (error) {
    fail(
      "reader_inventory_node_health_unavailable",
      "The configured Node reader health snapshot could not be read or parsed.",
      error,
    );
  }
  const health = await assertCurrentNodeHealth(healthValue, source, now, ports.processRunning);
  const nodeIdentityHash = calculateNodeRuntimeReaderIdentityHash(health.eventReaderIdentity!);
  const readers = [
    {
      readerId: "reader_local_runtime",
      readerKind: "local" as const,
      peerIdentityHash: null,
      capabilities: createEventReaderCapabilities(),
    },
    {
      readerId: readerId("node", nodeIdentityHash),
      readerKind: "node" as const,
      peerIdentityHash: nodeIdentityHash,
      capabilities: health.eventReader!,
    },
  ];
  readers.sort((left, right) =>
    left.readerId < right.readerId ? -1 : left.readerId > right.readerId ? 1 : 0,
  );
  return {
    schemaVersion: 2,
    projectId: source.projectId,
    observedAt: now.toISOString(),
    authority: {
      kind: "repository_node_fleet_v1",
      repositoryIdentityHash: source.repositoryIdentityHash,
      inventoryHash: source.inventoryHash,
    },
    readers,
  };
}
