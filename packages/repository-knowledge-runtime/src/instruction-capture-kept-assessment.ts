// ADR-0755: an owner turn's assessment, kept while the cross-check that follows it waits. The
// cross-check runs outside the share and the turn's quantum, so it waits only for a provider pause
// or a call in flight; without the kept assessment, the next cycle would assess the owner turn
// again and spend another call doing so.
import { readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import {
  assessInstructionCapture,
  type InstructionCaptureAssessmentCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import {
  readCaptureAssessmentInputs,
  type CaptureAssessmentInputs,
  type CycleInstructionCatalog,
} from "./instruction-capture-inputs.js";
import {
  INSTRUCTION_CAPTURE_ROOT,
  readPrivate,
  writePrivate,
} from "./instruction-capture-private-file.js";
import {
  INSTRUCTION_CAPTURE_QUEUE_ROOT,
  type QueuedInstructionCapture,
} from "./instruction-capture-queue.js";
import { knowledgeProviderAdmissionState } from "./provider-admission.js";

const KEPT_ASSESSMENT_ROOT = `${INSTRUCTION_CAPTURE_ROOT}/assessed`;
const KEPT_NAME = /^kcap_[a-f0-9]{24}\.json$/u;

interface KeptAssessment {
  schemaVersion: 1;
  captureId: string;
  promptDigest: string;
  provider: "codex" | "claude";
  value: unknown;
  openPlanItems: CaptureAssessmentInputs["openPlanItems"];
  /** As in `CaptureTurnCall`; absent in a record of a release that did not keep it. */
  rulesOfUnknownState?: string[];
  assessedAt: string;
}

function keptPath(root: string, captureId: string): string {
  return resolve(root, KEPT_ASSESSMENT_ROOT, `${captureId}.json`);
}

/** The kept assessment of this queued turn; one of other words or an unreadable one is none. */
async function readKeptAssessment(
  root: string,
  capture: QueuedInstructionCapture,
): Promise<KeptAssessment | null> {
  const value = (await readPrivate(
    root,
    KEPT_ASSESSMENT_ROOT,
    `${capture.captureId}.json`,
  )) as Partial<KeptAssessment> | null;
  if (
    value?.schemaVersion === 1 &&
    value.captureId === capture.captureId &&
    value.promptDigest === capture.promptDigest &&
    (value.provider === "codex" || value.provider === "claude") &&
    "value" in value &&
    Array.isArray(value.openPlanItems) &&
    (value.rulesOfUnknownState === undefined || Array.isArray(value.rulesOfUnknownState)) &&
    typeof value.assessedAt === "string"
  )
    return value as KeptAssessment;
  return null;
}

/** Keeps a turn's assessment that could not settle it, so a later cycle does without another. */
export async function keepCaptureAssessment(
  root: string,
  capture: QueuedInstructionCapture,
  { call, inputs, kept, rulesOfUnknownState }: CaptureTurnCall,
  now: Date,
): Promise<void> {
  if (kept || call.status !== "assessed") return;
  const record: KeptAssessment = {
    schemaVersion: 1,
    captureId: capture.captureId,
    promptDigest: capture.promptDigest,
    provider: call.provider,
    value: call.value,
    openPlanItems: inputs?.openPlanItems ?? [],
    rulesOfUnknownState: [...rulesOfUnknownState],
    assessedAt: now.toISOString(),
  };
  await writePrivate(root, KEPT_ASSESSMENT_ROOT, `${capture.captureId}.json`, record);
}

export async function dropCaptureAssessment(root: string, captureId: string): Promise<void> {
  if (!KEPT_NAME.test(`${captureId}.json`)) return;
  await rm(keptPath(root, captureId), { force: true });
}

/** Drops kept assessments whose turn left the queue, settled elsewhere or expired. */
export async function pruneKeptCaptureAssessments(root: string): Promise<void> {
  const names = async (directory: string) =>
    (await readdir(resolve(root, directory)).catch(() => [] as string[])).filter((name) =>
      KEPT_NAME.test(name),
    );
  const queued = new Set(await names(INSTRUCTION_CAPTURE_QUEUE_ROOT));
  for (const name of await names(KEPT_ASSESSMENT_ROOT))
    if (!queued.has(name)) await rm(resolve(root, KEPT_ASSESSMENT_ROOT, name), { force: true });
}

/**
 * Why the cross-check of a kept assessment would be deferred now, before the cycle reads the
 * catalog to settle it, or null when it may run. The cross-check is admitted outside the share
 * and the turn's quantum (ADR-0755), so only a pause or a call already in flight holds it: one at
 * a time while a turn runs, the host's two otherwise.
 */
async function crossCheckWait(
  context: InstructionCaptureContext,
): Promise<Extract<InstructionCaptureAssessmentCall, { status: "deferred" }>["reason"] | null> {
  const admission = await knowledgeProviderAdmissionState({
    provider: context.provider,
    ...(context.admissionDirectory === undefined ? {} : { directory: context.admissionDirectory }),
  });
  if (admission.paused) return "knowledge_provider_paused";
  const liveWorkPending = await context.liveWorkPending();
  if (liveWorkPending && admission.activeCalls >= 1) return "knowledge_foreground_yield";
  if (admission.activeCalls >= 2) return "knowledge_capacity_unavailable";
  return null;
}

/** One queued turn's call: a fresh assessment, or the kept one whose cross-check waited. */
export interface CaptureTurnCall {
  call: InstructionCaptureAssessmentCall;
  /** Set once the turn's inputs are read; a kept assessment brings its own plan items. */
  inputs?: Pick<CaptureAssessmentInputs, "catalog" | "practice" | "openPlanItems">;
  kept: boolean;
  /**
   * The rules whose state the catalog of the assessment did not know, by their paths. The catalog
   * may be older than the store the turn settles against, and always is for a kept assessment.
   */
  rulesOfUnknownState: readonly string[];
}

/**
 * Assesses one queued turn, or takes its kept assessment. A fresh assessment reads its inputs only
 * once its call is admitted (pli_97862789); a kept one reads the catalog only when its cross-check
 * may run, and settles against the store as it is then, as a fresh one does.
 */
export async function assessOrTakeKeptCapture(
  context: InstructionCaptureContext,
  capture: QueuedInstructionCapture,
  catalog: CycleInstructionCatalog,
): Promise<CaptureTurnCall> {
  const root = context.storage.paths.repositoryRoot;
  const kept = await readKeptAssessment(root, capture);
  if (kept === null) {
    const admitted: { inputs?: CaptureAssessmentInputs } = {};
    const call = await assessInstructionCapture({
      context,
      captureId: capture.captureId,
      async prepare() {
        admitted.inputs = await readCaptureAssessmentInputs(context, capture, catalog);
        return admitted.inputs.assessment;
      },
    });
    return {
      call,
      ...(admitted.inputs === undefined ? {} : { inputs: admitted.inputs }),
      kept: false,
      rulesOfUnknownState: admitted.inputs?.catalog.rulesOfUnknownState ?? [],
    };
  }
  const { rulesOfUnknownState = [] } = kept;
  const wait = await crossCheckWait(context);
  if (wait !== null)
    return { call: { status: "deferred", reason: wait }, kept: true, rulesOfUnknownState };
  return {
    call: { status: "assessed", provider: kept.provider, value: kept.value, usage: null },
    inputs: { catalog: await catalog.read(), practice: null, openPlanItems: kept.openPlanItems },
    kept: true,
    rulesOfUnknownState,
  };
}
