import { listWorkspaceIntegrationAttempts } from "@lervo/agent-workforce";
import type { ProjectStorage } from "@lervo/project-storage";
import { stableId } from "@lervo/repository-knowledge";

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

/**
 * Whether the stage that landed an integration recorded its result (ADR-0961). A completed writer
 * is not enough: an integrator that ends between the ref and the live checkout is resumed under the
 * same stage input, and nothing it still works from may go before that stage is recorded.
 *
 * The answer comes from the integration attempt a workspace names as its evidence, whose integrator
 * assignment the stage record names. Attempts and stage records are read once, when first needed.
 */
export function recordedIntegrations(storage: ProjectStorage) {
  let integrators: Promise<ReadonlyMap<string, string>> | null = null;
  const recorded = new Map<string, ReadonlySet<string>>();
  return async (obligationId: string, integrationEvidenceId: string): Promise<boolean> => {
    integrators ??= listWorkspaceIntegrationAttempts(storage.paths.repositoryRoot).then(
      (attempts) =>
        new Map(
          attempts
            .filter((attempt) => attempt.state === "integrated")
            .map((attempt) => [attempt.attemptId, attempt.integrationAssignmentId]),
        ),
    );
    const integrator = (await integrators).get(integrationEvidenceId);
    if (integrator === undefined) return false;
    let assignments = recorded.get(obligationId);
    if (assignments === undefined) {
      assignments = recordedAssignments(storage.events, obligationId);
      recorded.set(obligationId, assignments);
    }
    return assignments.has(integrator);
  };
}
