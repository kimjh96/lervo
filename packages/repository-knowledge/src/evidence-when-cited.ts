import { loadProjectManifest } from "@lervo/project";

import type { CitedEvidenceProject } from "./cited-evidence-index.js";
import type { EvidenceOutsideScan } from "./impact.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import type { CitedUnits } from "./scan-unit-lookup.js";
import { SupplementalEvidenceUnits } from "./supplemental-evidence-units.js";
import type { RepositorySupplementalSource } from "./types.js";

/** The two ways to the evidence of a project: what an index answers, and all of it. */
export interface CitedEvidenceReads {
  /** Of what is asked, what the evidence holds; null when only all of it can answer (ADR-1199). */
  held(asked: CitedUnits, project: CitedEvidenceProject): Promise<CitedUnits | null>;
  collect(): Promise<readonly RepositorySupplementalSource[]>;
}

/**
 * The verification results and execution events of a project, read only once a claim or a relation
 * cites a unit the repository does not hold (ADR-1177). An index answers from the events recorded
 * since the last ask; only when it cannot is all evidence collected, once.
 */
export class EvidenceWhenCited implements EvidenceOutsideScan {
  private project: Promise<CitedEvidenceProject> | undefined;
  private window: Promise<SupplementalEvidenceUnits> | undefined;

  constructor(
    private readonly repositoryRoot: string,
    private readonly reads: CitedEvidenceReads,
  ) {}

  /** Whether an answer rested on the evidence; one that did not holds whatever is recorded since. */
  get asked(): boolean {
    return this.project !== undefined;
  }

  async held(asked: CitedUnits): Promise<CitedUnits> {
    const project = await (this.project ??= this.readProject());
    if (this.window === undefined) {
      const held = await this.reads.held(asked, project);
      if (held !== null) return held;
    }
    return (await (this.window ??= this.collected(project))).held(asked);
  }

  private async readProject(): Promise<CitedEvidenceProject> {
    const [{ projectId }, { limits }] = await Promise.all([
      loadProjectManifest(this.repositoryRoot),
      loadRepositoryKnowledgePolicy(this.repositoryRoot),
    ]);
    return { projectId, limits };
  }

  private async collected(project: CitedEvidenceProject): Promise<SupplementalEvidenceUnits> {
    const sources = await this.reads.collect();
    return new SupplementalEvidenceUnits(project.projectId, sources, project.limits.maxFileBytes);
  }
}
