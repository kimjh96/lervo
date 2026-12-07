// ADR-0755: an owner turn's assessment, kept while the cross-check that follows it waits. The
// resident allows one provider call per worker turn (ADR-0752), so an assessment's cross-check
// always runs in a later turn; without the kept assessment, that turn assessed the owner turn
// again and deferred the cross-check again, and spent every foreground share doing so.
import { readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { providerAdmissionHolds } from "./foreground-share.js";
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
import { recordForegroundShareWait } from "./provider-admission-database.js";

const KEPT_ASSESSMENT_ROOT = `${INSTRUCTION_CAPTURE_ROOT}/assessed`;
const KEPT_NAME = /^kcap_[a-f0-9]{24}\.json$/u;

interface KeptAssessment {
  schemaVersion: 1;
  captureId: string;
  promptDigest: string;
  provider: "codex" | "claude";
  value: unknown;
  openPlanItems: CaptureAssessmentInputs["openPlanItems"];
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
    keptPath(root, capture.captureId),
  )) as Partial<KeptAssessment> | null;
  if (
    value?.schemaVersion === 1 &&
    value.captureId === capture.captureId &&
    value.promptDigest === capture.promptDigest &&
    (value.provider === "codex" || value.provider === "claude") &&
    "value" in value &&
    Array.isArray(value.openPlanItems) &&
    typeof value.assessedAt === "string"
  )
    return value as KeptAssessment;
  return null;
}

/** Keeps an assessment whose cross-check was deferred, so a later cycle settles it without one. */
export async function keepCaptureAssessment(
  root: string,
  capture: QueuedInstructionCapture,
  call: { provider: "codex" | "claude"; value: unknown },
  openPlanItems: CaptureAssessmentInputs["openPlanItems"],
  now: Date,
): Promise<void> {
  const record: KeptAssessment = {
    schemaVersion: 1,
    captureId: capture.captureId,
    promptDigest: capture.promptDigest,
    provider: call.provider,
    value: call.value,
    openPlanItems,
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
 * catalog to settle it, or null when it may run. A turn the running turn's share holds counts as
 * owner-turn work waiting for it (ADR-0755).
 */
async function crossCheckWait(
  context: InstructionCaptureContext,
): Promise<Extract<InstructionCaptureAssessmentCall, { status: "deferred" }>["reason"] | null> {
  if (context.providerQuantum !== undefined && context.providerQuantum.remaining <= 0)
    return "knowledge_capacity_unavailable";
  const directory =
    context.admissionDirectory === undefined ? {} : { directory: context.admissionDirectory };
  const admission = await knowledgeProviderAdmissionState({
    provider: context.provider,
    ...directory,
  });
  const liveWorkPending = await context.liveWorkPending();
  if (!providerAdmissionHolds(admission, liveWorkPending)) return null;
  if (admission.paused) return "knowledge_provider_paused";
  if (!liveWorkPending) return "knowledge_capacity_unavailable";
  await recordForegroundShareWait({ shareClass: "owner_turns", ...directory });
  return "knowledge_foreground_yield";
}

/** One queued turn's call: a fresh assessment, or the kept one whose cross-check waited. */
export interface CaptureTurnCall {
  call: InstructionCaptureAssessmentCall;
  /** Set once the turn's inputs are read; a kept assessment brings its own plan items. */
  inputs?: Pick<CaptureAssessmentInputs, "catalog" | "practice" | "openPlanItems">;
  kept: boolean;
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
    };
  }
  const wait = await crossCheckWait(context);
  if (wait !== null) return { call: { status: "deferred", reason: wait }, kept: true };
  return {
    call: { status: "assessed", provider: kept.provider, value: kept.value, usage: null },
    inputs: { catalog: await catalog.read(), practice: null, openPlanItems: kept.openPlanItems },
    kept: true,
  };
}
