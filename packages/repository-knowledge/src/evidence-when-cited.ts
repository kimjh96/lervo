import { loadProjectManifest } from "@lervo/project";

import type { EvidenceOutsideScan } from "./impact.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import type { CitedUnits } from "./scan-unit-lookup.js";
import { SupplementalEvidenceUnits } from "./supplemental-evidence-units.js";
import type { RepositorySupplementalSource } from "./types.js";

/**
 * The verification results and execution events of a project, read only once a claim or a relation
 * cites a unit the repository does not hold (ADR-1177). They grow with every recorded event, and
 * reading them walks the whole event log, so an inspection that no citation sends there does not.
 */
export class EvidenceWhenCited implements EvidenceOutsideScan {
  private window: Promise<SupplementalEvidenceUnits> | undefined;

  constructor(
    private readonly repositoryRoot: string,
    private readonly collect: () => Promise<readonly RepositorySupplementalSource[]>,
  ) {}

  /** Whether an answer rested on the evidence; one that did not holds whatever is recorded since. */
  get asked(): boolean {
    return this.window !== undefined;
  }

  async held(asked: CitedUnits): Promise<CitedUnits> {
    return (await (this.window ??= this.read())).held(asked);
  }

  private async read(): Promise<SupplementalEvidenceUnits> {
    const [{ projectId }, { limits }, sources] = await Promise.all([
      loadProjectManifest(this.repositoryRoot),
      loadRepositoryKnowledgePolicy(this.repositoryRoot),
      this.collect(),
    ]);
    return new SupplementalEvidenceUnits(projectId, sources, limits.maxFileBytes);
  }
}
