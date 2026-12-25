import { listReadableWorkspaceIntegrationAttempts } from "@lervo/agent-workforce";
import type { ProjectStorage } from "@lervo/project-storage";
import { stableId } from "@lervo/repository-knowledge";
import type { UnreadIntegrationAttempts } from "./unread-integration-attempts.js";

const STAGE_RECORDED = "repository.knowledge.stage.recorded";
const EVENT_PAGE = 1_000;

/** Assignments whose result a settled stage of this obligation recorded, read from its baseline on. */
function recordedAssignments(
  events: ProjectStorage["events"],
  obligationId: string,
): ReadonlySet<string> {
  const recorded = new Set<string>();
  const baseline = events.get(stableId("evt", [obligationId, "baseline"], 32));
  // Without its baseline nothing about the obligation is known, so nothing counts as recorded.
  if (baseline === null) return recorded;
  let afterSeq = baseline.seq;
  for (;;) {
    const page = events.list({ afterSeq, limit: EVENT_PAGE, types: [STAGE_RECORDED] });
    for (const event of page) {
      afterSeq = event.seq;
      const payload = event.payload as {
        obligationId?: unknown;
        state?: unknown;
        assignmentId?: unknown;
      };
      if (
        payload.obligationId === obligationId &&
        payload.state === "current" &&
        typeof payload.assignmentId === "string"
      )
        recorded.add(payload.assignmentId);
    }
    if (page.length < EVENT_PAGE) return recorded;
  }
}

export interface RecordedIntegrations {
  /** Whether the stage that landed the integration recorded its result. */
  isRecorded(obligationId: string, integrationEvidenceId: string): Promise<boolean>;
  /**
   * The attempt records that did not read, and how many integrations asked about had no readable
   * attempt meanwhile. Both are empty when nothing was asked.
   */
  unread(): Promise<UnreadIntegrationAttempts>;
}

/**
 * Whether the stage that landed an integration recorded its result (ADR-0961). A completed writer
 * is not enough: an integrator that ends between the ref and the live checkout is resumed under the
 * same stage input, and nothing it still works from may go before that stage is recorded.
 *
 * The answer comes from the integration attempt a workspace names as its evidence, whose integrator
 * assignment the stage record names. Attempts and stage records are read once, when first needed.
 * An attempt that does not read leaves its own checkouts standing and no others.
 */
export function recordedIntegrations(storage: ProjectStorage): RecordedIntegrations {
  let attempts: ReturnType<typeof listReadableWorkspaceIntegrationAttempts> | null = null;
  const recorded = new Map<string, ReadonlySet<string>>();
  let withoutAttempt = 0;
  return {
    async isRecorded(obligationId, integrationEvidenceId) {
      attempts ??= listReadableWorkspaceIntegrationAttempts(storage.paths.repositoryRoot);
      const attempt = (await attempts).attempts.find(
        (item) => item.attemptId === integrationEvidenceId,
      );
      if (attempt === undefined) withoutAttempt++;
      if (attempt?.state !== "integrated") return false;
      let assignments = recorded.get(obligationId);
      if (assignments === undefined) {
        assignments = recordedAssignments(storage.events, obligationId);
        recorded.set(obligationId, assignments);
      }
      return assignments.has(attempt.integrationAssignmentId);
    },
    async unread() {
      const recordIds = attempts === null ? [] : (await attempts).unreadable;
      return { recordIds, keptCheckouts: recordIds.length === 0 ? 0 : withoutAttempt };
    },
  };
}
