import { isUnverifiableEvidence } from "./evidence-read-errors.js";
import { executionEvidenceFailure } from "./execution-event-evidence.js";
import { ExecutionEventWindow } from "./execution-event-window.js";
import type { RepositorySupplementalSource } from "./types.js";
import {
  collectVerifiedExecutionWindow,
  type ExecutionEvidenceEvents,
} from "./verified-execution-window.js";

const maximumWindowEvents = 32_768;
const maximumWindowBytes = 16 * 1024 * 1024;

function recentWindowEvents(maximumEvents: number): number {
  if (
    !Number.isSafeInteger(maximumEvents) ||
    maximumEvents < 1 ||
    maximumEvents > maximumWindowEvents
  )
    throw new TypeError("The execution event window limit is invalid.");
  return maximumEvents;
}

/** Receives every event in a verified snapshot, including events outside the retained window. */
export class RecentExecutionEventProjection extends ExecutionEventWindow {
  constructor(maximumEvents: number) {
    super(recentWindowEvents(maximumEvents), maximumWindowBytes);
  }
}

/**
 * Returns the most recent execution events of the verified snapshot through the observed head,
 * within `maximumEvents` and 16 MiB. History length never makes it fail (ADR-0554); it never
 * establishes complete-history coverage. With `anchorRoot` it resumes after the recorded anchor
 * (ADR-0778).
 */
export function collectRecentExecutionEventSources(input: {
  events: ExecutionEvidenceEvents;
  maximumEvents: number;
  /**
   * `rethrow` lets a failure that is not about the evidence, such as a busy store or a bug, throw
   * as itself, for a reader that leaves unverifiable evidence out (ADR-0649).
   */
  operationalFailures?: "evidence" | "rethrow";
  /** The checkout whose private state holds the verified anchor (ADR-0778). */
  anchorRoot?: string;
  now?: Date;
}): RepositorySupplementalSource[] {
  const maximumEvents = recentWindowEvents(input.maximumEvents);
  try {
    return collectVerifiedExecutionWindow({
      events: input.events,
      maximumEvents,
      maximumBytes: maximumWindowBytes,
      ...(input.anchorRoot === undefined ? {} : { anchorRoot: input.anchorRoot }),
      ...(input.now === undefined ? {} : { now: input.now }),
    });
  } catch (error) {
    if (input.operationalFailures === "rethrow" && !isUnverifiableEvidence(error)) throw error;
    return executionEvidenceFailure();
  }
}
