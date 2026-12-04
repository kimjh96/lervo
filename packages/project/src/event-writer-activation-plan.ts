import {
  canonicalJson,
  readableEventSchemaVersions,
  type ActivatableEventSchemaVersion,
} from "@lervo/event-contract";
import type { EventWriterCoordinate } from "@lervo/schemas";
import type { EventWriterActivationEvidence } from "@lervo/schemas";

import { readEventWriterCoordinate } from "./event-writer-coordinate-contract.js";
import {
  createEventWriterActivationId,
  assertEventReaderEvidence,
  eventWriterActivationConfigurationHash,
  eventWriterSha256,
  readEventWriterActivationEvidence,
} from "./event-writer-evidence.js";
import { failEventWriterActivation } from "./event-writer-errors.js";

export interface EventWriterActivationPlan {
  schemaVersion: 1;
  planKind: "event_writer_selection";
  planId: string;
  repositoryRoot: string;
  projectId: string;
  status: "ready" | "current" | "blocked";
  blockers: Array<{ code: string; message: string }>;
  currentCoordinate: EventWriterCoordinate;
  currentContentHash: string | null;
  desiredCoordinate: EventWriterCoordinate;
  desiredContent: string;
  desiredContentHash: string;
  evidenceHash: string | null;
  activationEvidence: EventWriterActivationEvidence | null;
  operation: {
    path: ".lervo/data/event-contract.json";
    action: "create" | "update" | "unchanged";
    expectedCurrentHash: string | null;
    desiredHash: string;
  };
}

export function createEventWriterActivationPlan(input: {
  repositoryRoot: string;
  projectId: string;
  /** Kept only in the configuration hash, so coordinates written before ADR-0694 still match. */
  hubSyncEnabled: boolean;
  currentCoordinate: EventWriterCoordinate;
  currentContentHash: string | null;
  evidence: unknown;
  targetEventSchemaVersion?: ActivatableEventSchemaVersion;
}): EventWriterActivationPlan {
  const target = input.targetEventSchemaVersion ?? 2;
  if (target < 2 || !(readableEventSchemaVersions as readonly number[]).includes(target)) {
    failEventWriterActivation(
      "event_writer_evidence_invalid",
      "The requested writer version is unsupported.",
    );
  }
  const evidence = readEventWriterActivationEvidence(input.evidence);
  assertEventReaderEvidence(evidence.readers, target);
  if (evidence.projectId !== input.projectId) {
    failEventWriterActivation(
      "event_writer_evidence_invalid",
      "Activation evidence belongs to another project.",
    );
  }
  const evidenceHash = eventWriterSha256(canonicalJson(evidence));
  if (input.currentCoordinate.selectedEventSchemaVersion >= target) {
    const desiredContent = `${JSON.stringify(input.currentCoordinate, null, 2)}\n`;
    const desiredContentHash = eventWriterSha256(desiredContent);
    return {
      schemaVersion: 1,
      planKind: "event_writer_selection",
      planId: `evplan_${desiredContentHash.slice(7, 31)}`,
      repositoryRoot: input.repositoryRoot,
      projectId: input.projectId,
      status: "current",
      blockers: [],
      currentCoordinate: structuredClone(input.currentCoordinate),
      currentContentHash: input.currentContentHash,
      desiredCoordinate: structuredClone(input.currentCoordinate),
      desiredContent,
      desiredContentHash,
      evidenceHash,
      activationEvidence: evidence,
      operation: {
        path: ".lervo/data/event-contract.json",
        action: "unchanged",
        expectedCurrentHash: input.currentContentHash,
        desiredHash: desiredContentHash,
      },
    };
  }

  // ADR-0694: the readers are this host's local runtime and, when the Node registry holds one, the
  // repository's Node; the Hub reads nothing. The CLI gathers the evidence from the registry every
  // time, whatever `hubSyncEnabled` says, because this package cannot read the registry itself.
  const distributedKinds = evidence.readers.map((reader) => reader.readerKind).sort();
  const blockers =
    evidence.schemaVersion !== 2
      ? evidence.readers.some((reader) => reader.readerKind !== "local")
        ? [
            {
              code: "unexpected_remote_reader",
              message:
                "Reader evidence without inventory authority may name only the local runtime.",
            },
          ]
        : []
      : distributedKinds.join(",") !==
          (evidence.authority.kind === "repository_node_absent_v1" ? "local" : "local,node")
        ? [
            {
              code: "reader_inventory_incomplete",
              message:
                evidence.authority.kind === "repository_node_absent_v1"
                  ? "A repository without a registered Node has exactly the local runtime reader."
                  : "A repository with a registered Node has exactly the local runtime and Node readers.",
            },
          ]
        : [];
  const configurationHash = eventWriterActivationConfigurationHash({
    evidence,
    hubSyncEnabled: input.hubSyncEnabled,
  });
  const desiredCoordinate = readEventWriterCoordinate({
    // Each coordinate schema selects the event schema one above its own number.
    schemaVersion: target - 1,
    projectId: input.projectId,
    selectedEventSchemaVersion: target,
    activationEvidence: {
      activationId: createEventWriterActivationId({
        projectId: input.projectId,
        observedAt: evidence.observedAt,
        configurationHash,
        readers: evidence.readers,
        targetEventSchemaVersion: target,
      }),
      observedAt: evidence.observedAt,
      configurationHash,
      readers: evidence.readers,
    },
  });
  const desiredContent = `${JSON.stringify(desiredCoordinate, null, 2)}\n`;
  const desiredContentHash = eventWriterSha256(desiredContent);
  const planHash = eventWriterSha256(
    canonicalJson({
      projectId: input.projectId,
      currentContentHash: input.currentContentHash,
      desiredContentHash,
      evidenceHash,
    }),
  );
  return {
    schemaVersion: 1,
    planKind: "event_writer_selection",
    planId: `evplan_${planHash.slice(7, 31)}`,
    repositoryRoot: input.repositoryRoot,
    projectId: input.projectId,
    status: blockers.length === 0 ? "ready" : "blocked",
    blockers,
    currentCoordinate: structuredClone(input.currentCoordinate),
    currentContentHash: input.currentContentHash,
    desiredCoordinate,
    desiredContent,
    desiredContentHash,
    evidenceHash,
    activationEvidence: evidence,
    operation: {
      path: ".lervo/data/event-contract.json",
      action: input.currentContentHash === null ? "create" : "update",
      expectedCurrentHash: input.currentContentHash,
      desiredHash: desiredContentHash,
    },
  };
}

export function createEventWriterRollbackPlan(input: {
  repositoryRoot: string;
  projectId: string;
  currentCoordinate: EventWriterCoordinate;
  currentContentHash: string | null;
}): EventWriterActivationPlan {
  const desiredCoordinate: EventWriterCoordinate = {
    schemaVersion: 1,
    projectId: input.projectId,
    selectedEventSchemaVersion: 1,
    activationEvidence: null,
  };
  const desiredContent = `${JSON.stringify(desiredCoordinate, null, 2)}\n`;
  const desiredContentHash = eventWriterSha256(desiredContent);
  const current = input.currentCoordinate.selectedEventSchemaVersion === 1;
  const planHash = eventWriterSha256(
    canonicalJson({
      action: "rollback",
      projectId: input.projectId,
      currentContentHash: input.currentContentHash,
      desiredContentHash,
    }),
  );
  return {
    schemaVersion: 1,
    planKind: "event_writer_selection",
    planId: `evplan_${planHash.slice(7, 31)}`,
    repositoryRoot: input.repositoryRoot,
    projectId: input.projectId,
    status: current ? "current" : "ready",
    blockers: [],
    currentCoordinate: structuredClone(input.currentCoordinate),
    currentContentHash: input.currentContentHash,
    desiredCoordinate,
    desiredContent,
    desiredContentHash,
    evidenceHash: null,
    activationEvidence: null,
    operation: {
      path: ".lervo/data/event-contract.json",
      action: current ? "unchanged" : input.currentContentHash === null ? "create" : "update",
      expectedCurrentHash: input.currentContentHash,
      desiredHash: desiredContentHash,
    },
  };
}
