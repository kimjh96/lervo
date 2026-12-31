import type { EvidenceOutsideScan } from "./impact.js";
import type { CitedUnits } from "./scan-unit-lookup.js";
import { supplementalEvidenceUnit } from "./repository-source-units.js";
import {
  supplementalRepositorySource,
  supplementalSourceMalformed,
} from "./supplemental-evidence-source.js";
import type { RepositorySupplementalSource } from "./types.js";
import { RepositoryKnowledgeError } from "./types.js";

/** Cited unit versions and units as sorted lists, so two of them compare as JSON. */
export interface CitedUnitIds {
  versionIds: string[];
  unitIds: string[];
}

/** What a preparation asked the evidence window for, and what the window held of it. */
export interface EvidenceConsultation {
  asked: CitedUnitIds;
  held: CitedUnitIds;
}

/**
 * The verification and execution evidence a query reads apart from the repository scan
 * (ADR-0840). Its window moves whenever execution events are recorded, so it is not a scan input:
 * only claims and relations cite its units, and only a citation the scan does not hold is asked of
 * it. Each source is checked when the window is given; its units are made once, and only when asked.
 */
export class SupplementalEvidenceUnits implements EvidenceOutsideScan {
  private units: CitedUnits | undefined;

  constructor(
    private readonly projectId: string,
    private readonly sources: readonly RepositorySupplementalSource[],
    maxFileBytes: number,
  ) {
    const paths = new Set<string>();
    for (const supplemental of sources) {
      if (supplementalSourceMalformed(supplemental) || paths.has(supplemental.path))
        throw new RepositoryKnowledgeError(
          "knowledge_evidence_source_invalid",
          "The supplemental evidence source contract is invalid.",
        );
      paths.add(supplemental.path);
      if (Buffer.byteLength(supplemental.content) > maxFileBytes)
        throw new RepositoryKnowledgeError(
          "knowledge_source_limit_exceeded",
          "A supplemental evidence source exceeds the file byte limit.",
        );
    }
  }

  /** Of what is asked, the unit versions and units the window holds. */
  held(asked: CitedUnits): CitedUnits {
    const units = (this.units ??= this.allUnits());
    return {
      versionIds: new Set([...asked.versionIds].filter((id) => units.versionIds.has(id))),
      unitIds: new Set([...asked.unitIds].filter((id) => units.unitIds.has(id))),
    };
  }

  /** Whether the window holds, of what an earlier preparation asked, exactly what it held then. */
  holdsAsBefore(consulted: EvidenceConsultation): boolean {
    const held = this.held({
      versionIds: new Set(consulted.asked.versionIds),
      unitIds: new Set(consulted.asked.unitIds),
    });
    return JSON.stringify(sortedIds(held)) === JSON.stringify(consulted.held);
  }

  private allUnits(): CitedUnits {
    const units: CitedUnits = { versionIds: new Set(), unitIds: new Set() };
    for (const supplemental of this.sources) {
      const unit = supplementalEvidenceUnit(
        this.projectId,
        supplementalRepositorySource(this.projectId, supplemental),
        supplemental,
      );
      units.versionIds.add(unit.unitVersionId);
      units.unitIds.add(unit.unitId);
    }
    return units;
  }
}

/**
 * The window as one preparation asks it, recording that preparation's ask and what the window held.
 * With no window the ask is still recorded and nothing is held, so a later query that gives a window
 * reuses the preparation only when its window holds nothing of that ask either (ADR-0840).
 */
export function recordedEvidence(window: SupplementalEvidenceUnits | undefined): {
  evidence: EvidenceOutsideScan;
  consulted: () => EvidenceConsultation | null;
} {
  let consultation: EvidenceConsultation | null = null;
  return {
    evidence: {
      held: (asked) => {
        const held = window?.held(asked) ?? { versionIds: new Set(), unitIds: new Set() };
        consultation = { asked: sortedIds(asked), held: sortedIds(held) };
        return held;
      },
    },
    consulted: () => consultation,
  };
}

function sortedIds(units: CitedUnits): CitedUnitIds {
  return { versionIds: [...units.versionIds].sort(), unitIds: [...units.unitIds].sort() };
}
