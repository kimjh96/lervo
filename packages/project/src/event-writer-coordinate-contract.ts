import { readableEventSchemaVersions } from "@lervo/event-contract";
import { validateSchema, type EventWriterCoordinate } from "@lervo/schemas";

import {
  assertEventReaderEvidence,
  createEventWriterActivationId,
} from "./event-writer-evidence.js";
import { failEventWriterActivation } from "./event-writer-errors.js";

export function defaultEventWriterCoordinate(projectId: string): EventWriterCoordinate {
  return {
    schemaVersion: 1,
    projectId,
    selectedEventSchemaVersion: 1,
    activationEvidence: null,
  };
}

export function readEventWriterCoordinate(
  value: unknown,
  expectedProjectId?: string,
): EventWriterCoordinate {
  const validation = validateSchema("eventWriterCoordinate", value);
  if (!validation.valid) failUnreadEventWriterCoordinate(value, expectedProjectId);
  return readValidatedEventWriterCoordinate(value as EventWriterCoordinate, expectedProjectId);
}

const NEWEST_READABLE_EVENT_SCHEMA_VERSION =
  readableEventSchemaVersions[readableEventSchemaVersions.length - 1];

/**
 * Why a coordinate that fails this release's contract was not read. A coordinate that selects an
 * event schema newer than this release reads was written by a newer Lervo, as an upgrade does while
 * an older core still drains its turns, so it is `event_writer_schema_newer`, never a damaged file
 * (pli_5ab7aaeb). Anything else is `event_writer_coordinate_invalid`.
 */
export function failUnreadEventWriterCoordinate(value: unknown, expectedProjectId?: string): never {
  const fields =
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const selected = fields.selectedEventSchemaVersion;
  const ownProject = expectedProjectId === undefined || fields.projectId === expectedProjectId;
  if (
    ownProject &&
    typeof selected === "number" &&
    Number.isSafeInteger(selected) &&
    selected > NEWEST_READABLE_EVENT_SCHEMA_VERSION
  )
    failEventWriterActivation(
      "event_writer_schema_newer",
      `The repository selects event schema ${String(selected)}, and this Lervo reads up to ${String(NEWEST_READABLE_EVENT_SCHEMA_VERSION)}.`,
    );
  failEventWriterActivation(
    "event_writer_coordinate_invalid",
    "The event writer coordinate does not satisfy its versioned contract.",
  );
}

/** Internal continuation after either public validation or owned JSON parsing. */
export function readValidatedEventWriterCoordinate(
  coordinate: EventWriterCoordinate,
  expectedProjectId?: string,
): EventWriterCoordinate {
  if (expectedProjectId !== undefined && coordinate.projectId !== expectedProjectId) {
    failEventWriterActivation(
      "event_writer_coordinate_invalid",
      "The event writer coordinate belongs to another project.",
    );
  }
  if (coordinate.selectedEventSchemaVersion !== 1) {
    assertEventReaderEvidence(
      coordinate.activationEvidence.readers,
      coordinate.selectedEventSchemaVersion,
    );
    const activation = coordinate.activationEvidence;
    const expectedId = createEventWriterActivationId({
      projectId: coordinate.projectId,
      observedAt: activation.observedAt,
      configurationHash: activation.configurationHash,
      readers: activation.readers,
      targetEventSchemaVersion: coordinate.selectedEventSchemaVersion,
    });
    if (activation.activationId !== expectedId) {
      failEventWriterActivation(
        "event_writer_coordinate_invalid",
        "The event writer activation identity does not match its evidence.",
      );
    }
  }
  return structuredClone(coordinate);
}
