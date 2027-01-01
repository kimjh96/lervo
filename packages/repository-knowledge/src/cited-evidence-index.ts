import type { EventEnvelope } from "@lervo/schemas";
import type { EventStore } from "@lervo/storage-contract";

import { executionEvidenceFailure, MAX_EVENT_BYTES } from "./execution-event-evidence.js";
import { executionPagesBounds } from "./execution-event-pages.js";
import { heldByCarriedWindow } from "./execution-window-units.js";
import type { CitedUnits } from "./scan-unit-lookup.js";
import type { RepositoryKnowledgePolicy } from "./types.js";
import type { VerificationResultReads } from "./verification-result-reading.js";
import { heldByVerificationResults } from "./verification-result-units.js";
import {
  advanceVerifiedExecutionWindow,
  type ExecutionEvidenceEvents,
} from "./verified-execution-window.js";

/** What a project's claims and relations may cite, and the limits a collection of it keeps. */
export interface CitedEvidenceProject {
  projectId: string;
  limits: RepositoryKnowledgePolicy["limits"];
}

/**
 * Of what is asked, the units that the verification results and the execution event pages of a
 * project hold, as `SupplementalEvidenceUnits` answers over both collections (ADR-1199). It reads
 * the events recorded since the last ask, the results they completed, and what a hit names. Null
 * when only the whole collections can answer; the caller then collects them, and a failure they
 * report is theirs.
 */
export async function heldByEvidenceIndex(
  input: VerificationResultReads & {
    /** The checkout whose private state holds the carried window and its units. */
    root: string;
    project: CitedEvidenceProject;
    events: ExecutionEvidenceEvents & Pick<EventStore, "get">;
    asked: CitedUnits;
    now?: Date;
  },
): Promise<CitedUnits | null> {
  const { root, project, events, asked } = input;
  // A collection refuses a source over the file limit, which the index does not know by name.
  if (project.limits.maxFileBytes < MAX_EVENT_BYTES) return null;
  const results = await heldByVerificationResults({
    root,
    projectId: project.projectId,
    events,
    artifacts: input.artifacts,
    loadSuite: input.loadSuite,
    asked,
    maximumFileBytes: project.limits.maxFileBytes,
  });
  if (results === "must_collect") return null;
  const executed = heldByExecutionEvents({ root, project, events, asked, now: input.now });
  return executed === "window_does_not_hold"
    ? null
    : {
        versionIds: new Set([...results.versionIds, ...executed.versionIds]),
        unitIds: new Set([...results.unitIds, ...executed.unitIds]),
      };
}

function heldByExecutionEvents(input: {
  root: string;
  project: CitedEvidenceProject;
  events: ExecutionEvidenceEvents & Pick<EventStore, "get">;
  asked: CitedUnits;
  now: Date | undefined;
}): CitedUnits | "window_does_not_hold" {
  const bounds = executionPagesBounds(input.project.limits);
  const head = windowThroughHead(input, bounds);
  if (head === null) return { versionIds: new Set(), unitIds: new Set() };
  // Outside the reads above: a row that cannot be written says nothing of the evidence.
  return heldByCarriedWindow({
    root: input.root,
    projectId: input.project.projectId,
    head,
    bounds,
    asked: input.asked,
  });
}

/** The latest event, once the carried window was brought through it; null for an empty store. */
function windowThroughHead(
  input: Pick<Parameters<typeof heldByExecutionEvents>[0], "root" | "events" | "now">,
  bounds: ReturnType<typeof executionPagesBounds>,
): EventEnvelope | null {
  try {
    const head = input.events.latest();
    if (head !== null)
      advanceVerifiedExecutionWindow({
        events: input.events,
        head,
        ...bounds,
        anchorRoot: input.root,
        ...(input.now === undefined ? {} : { now: input.now }),
      });
    return head;
  } catch {
    // As `collectExecutionEventSourcePages` reports every failure of the same reads.
    return executionEvidenceFailure();
  }
}
