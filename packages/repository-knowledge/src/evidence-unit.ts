import { EXECUTION_EVENT_SOURCE_ADAPTER } from "./execution-event-evidence.js";
import { supplementalEvidenceUnit } from "./repository-source-units.js";
import { supplementalRepositorySource } from "./supplemental-evidence-source.js";
import type { RepositorySourceUnit, RepositorySupplementalSource } from "./types.js";
import { VERIFICATION_RESULT_SOURCE_ADAPTER } from "./verification-result-reading.js";

/** The one unit a project has of an evidence source, as a scan that holds the source makes it. */
export const evidenceUnitOf = (
  projectId: string,
  source: RepositorySupplementalSource,
): RepositorySourceUnit =>
  supplementalEvidenceUnit(projectId, supplementalRepositorySource(projectId, source), source);

/**
 * Names how a project's evidence units are derived: the unit version of one fixed source of each
 * kind, under its adapter. Unit ids kept under another name were made for another project or by another derivation.
 */
export function evidenceUnitDerivation(projectId: string): string {
  const fixed = { classification: "ordinary", content: "{}\n", title: "probe" } as const;
  const event = evidenceUnitOf(projectId, {
    ...fixed,
    path: "@event/evt_probe",
    kind: "execution_event",
    origin: "execution_event_store",
    unitKind: "event",
    locator: "event:evt_probe",
    adapter: EXECUTION_EVENT_SOURCE_ADAPTER,
  });
  const verification = evidenceUnitOf(projectId, {
    ...fixed,
    path: "@verification/ver_probe",
    kind: "verification_result",
    origin: "verification_event_cas",
    unitKind: "verification",
    locator: "verification:ver_probe",
    adapter: VERIFICATION_RESULT_SOURCE_ADAPTER,
  });
  return `${event.unitVersionId} ${verification.unitVersionId}`;
}
