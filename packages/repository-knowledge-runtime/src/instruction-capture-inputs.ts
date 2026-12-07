// What one owner-turn assessment sends (ADR-0467): the instruction catalog, the preceding work,
// open plan items, and pending owner rules. Read only once the governed call is admitted, so a
// cycle that yields to the foreground or waits for capacity reads neither the repository nor the
// practice state (pli_97862789).
import {
  listDurableInstructionCandidates,
  type DurableInstructionCatalogInspection,
} from "@lervo/repository-knowledge";

import type {
  InstructionCaptureAssessmentInputs,
  InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import type { QueuedInstructionCapture } from "./instruction-capture-queue.js";
import { captureTurnRequest } from "./instruction-capture-turn-request.js";
import { inspectStoreAwareInstructionCatalog } from "./instruction-store-planning.js";
import { openPlanItemsForCapture } from "./plan-ledger-capture.js";
import { preparePracticeCapture, type PracticeCaptureAttachment } from "./practice-capture.js";

const MAXIMUM_PENDING_OWNER_RULES = 16;

/**
 * Rules stored but not applied yet, so a second phrasing of the same rule is judged `covered`
 * instead of becoming a duplicate candidate. Normalized text only, never turns.
 */
async function pendingOwnerRules(
  root: string,
): Promise<Array<{ title: string; statement: string }>> {
  const candidates = await listDurableInstructionCandidates(root).catch(() => []);
  return candidates
    .map((candidate) => ({
      title: candidate.instruction.title ?? candidate.ruleId,
      statement: candidate.instruction.statement ?? "",
    }))
    .slice(0, MAXIMUM_PENDING_OWNER_RULES);
}

/** The instruction catalog a cycle reads at its first admitted call, then shares. */
export interface CycleInstructionCatalog {
  read(): Promise<DurableInstructionCatalogInspection>;
  /** The catalog if a call of this cycle has read it; null if none has. */
  current(): DurableInstructionCatalogInspection | null;
}

export function cycleInstructionCatalog(root: string): CycleInstructionCatalog {
  let catalog: DurableInstructionCatalogInspection | null = null;
  return {
    async read() {
      catalog ??= await inspectStoreAwareInstructionCatalog(root);
      return catalog;
    },
    current: () => catalog,
  };
}

/** One turn's inputs, kept for settling the turn after its assessment. */
export interface CaptureAssessmentInputs {
  catalog: DurableInstructionCatalogInspection;
  practice: PracticeCaptureAttachment | null;
  openPlanItems: ReturnType<typeof openPlanItemsForCapture>;
  assessment: InstructionCaptureAssessmentInputs;
}

export async function readCaptureAssessmentInputs(
  context: InstructionCaptureContext,
  capture: QueuedInstructionCapture,
  cycleCatalog: CycleInstructionCatalog,
): Promise<CaptureAssessmentInputs> {
  const root = context.storage.paths.repositoryRoot;
  const catalog = await cycleCatalog.read();
  const practice = await preparePracticeCapture(context, capture).catch(() => null);
  const openPlanItems = openPlanItemsForCapture(context.storage);
  return {
    catalog,
    practice,
    openPlanItems,
    assessment: {
      ...(practice?.validateDisclosure === undefined
        ? {}
        : { validatePrecedingWork: practice.validateDisclosure }),
      request: {
        ...(practice === null ? {} : { precedingWork: practice.data }),
        ...(await captureTurnRequest(root, capture)),
        openPlanItems,
        semanticCatalog: {
          ...catalog.semanticCatalog,
          pendingOwnerRules: await pendingOwnerRules(root),
        },
      },
      catalogEntries: catalog.semanticCatalog.canonicalInstructions.entries,
      sourceRevision: catalog.sourceSnapshotId,
    },
  };
}
