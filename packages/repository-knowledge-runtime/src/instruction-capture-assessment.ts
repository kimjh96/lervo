import { pauseKnowledgeProviderFailure } from "./provider-failure-pause.js";
import { admittedBackgroundContext, backgroundProviderOptions } from "./background-provider.js";
import { documentIdForPath } from "@lervo/context";
import { createTurnMeasurement, recordTurnMeasurement } from "@lervo/execution-contract";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  instructionCaptureAssessmentInstruction,
  instructionCaptureRequest,
  canonicalJson,
  KNOWLEDGE_TURN_QUANTUM_SPENT,
  sanitizePracticeText,
  type InstructionCaptureRequestInput,
} from "@lervo/repository-knowledge";
import {
  createNoCapabilityProviderJsonRunner,
  KnowledgeProviderAvailabilityError,
  type ProviderJsonUsage,
} from "@lervo/repository-knowledge-compiler";

import { knowledgeReviewCallCeiling } from "./change-review-host.js";
import { acquireKnowledgeProviderAdmission } from "./provider-admission.js";
import type { OutsideSharePurpose } from "./foreground-share.js";
import type { ProviderJsonRequest } from "@lervo/schemas";

export const INSTRUCTION_CAPTURE_STAGE = "instruction_capture";
/** Background assessment never blocks a hook, so it may wait for a slow provider start. */
const ASSESSMENT_TIMEOUT_MILLISECONDS = 120_000;
const nativeCounterSemantics = {
  codex: "codex.exec-json.turn-completed.usage",
  claude: "claude.json.result.model-usage",
} as const;

export interface InstructionCaptureContext {
  storage: ProjectStorage;
  provider: "codex" | "claude";
  executable?: string;
  admissionDirectory?: string;
  signal: AbortSignal;
  liveWorkPending(): Promise<boolean>;
  now(): Date;
  providerQuantum?: { remaining: number };
  /** Told each governed call that was put off, by its stage and reason; the cycle counts them. */
  noteDeferredCall?(stage: string, reason: GovernedCallDeferral): void;
}

/** Why a governed call was put off instead of answered or failed. */
export type GovernedCallDeferral =
  | "knowledge_authority_unavailable"
  | "knowledge_capacity_unavailable"
  | "knowledge_foreground_yield"
  | "knowledge_provider_paused"
  /** The cycle's owner-turn work already spent its provider call (ADR-0881). */
  | typeof KNOWLEDGE_TURN_QUANTUM_SPENT
  | "provider_not_admitted";

export type InstructionCaptureAssessmentCall =
  | {
      status: "assessed";
      provider: "codex" | "claude";
      value: unknown;
      usage: ProviderJsonUsage | null;
    }
  | { status: "failed" }
  | {
      status: "deferred";
      attempted?: boolean;
      reason: GovernedCallDeferral;
    };

/**
 * ADR-0459 measurement for one assessment: the canonical instructions Lervo supplied as context
 * and the provider-reported usage, attributed to `knowledge_worker` / `instruction_capture`.
 * Missing usage is recorded as unavailable, never as zero.
 */
async function recordCaptureUsage(input: {
  context: InstructionCaptureContext;
  call: GovernedCallIdentity;
  catalogEntries: CatalogEntries;
  sourceRevision: string;
  admissionObservationHash: string;
  usage: ProviderJsonUsage | null;
}): Promise<void> {
  const suffix = input.call.captureId.slice("kcap_".length);
  await recordTurnMeasurement(
    input.context.storage,
    createTurnMeasurement({
      coordinates: {
        projectId: input.context.storage.manifest.projectId,
        runId: `run_${input.call.runPrefix}_${suffix}`,
        sessionId: `ses_${input.call.runPrefix}_${suffix}`,
      },
      attribution: {
        agentId: null,
        conversationDigest: null,
        channel: "knowledge_worker",
        turnEventId: `${input.call.turnEventPrefix}_${suffix}`,
        stage: input.call.stage,
      },
      source: {
        provider: input.context.provider,
        adapterId: `${input.context.provider}/no-capability-json`,
        adapterVersion: "1",
        nativeCounterSemanticsId: nativeCounterSemantics[input.context.provider],
        requestedModel: null,
        providerSessionId: input.admissionObservationHash,
      },
      usage:
        input.usage === null
          ? { status: "unavailable", reasonCode: "knowledge_usage_unavailable" }
          : { status: "observed", source: "provider_reported", usage: input.usage },
      context: {
        sourceRevision: input.sourceRevision,
        documents: input.catalogEntries.map((entry) => ({
          documentId: documentIdForPath(entry.path),
          contentHash: entry.contentHash,
          byteCount: Buffer.byteLength(entry.excerpt, "utf8"),
          ruleId: "knowledge_worker.instruction_capture",
        })),
      },
      occurredAt: input.context.now().toISOString(),
    }),
  );
}

/** Measurement coordinates of one governed call; the capture ID keeps retries idempotent. */
interface GovernedCallIdentity {
  captureId: string;
  runPrefix: string;
  turnEventPrefix: string;
  stage: string;
  /**
   * A scope call for an owner rule text an applied statement marked and no derivation has
   * decided (ADR-0733), or an enforcement call of a text no derivation has run on (ADR-0769). It
   * does not spend the cycle's provider quantum and is admitted outside the foreground share's
   * class order; the caller bounds it to two calls per text.
   */
  placement?: boolean;
  /**
   * A call that judges a turn its `Stop` left unchecked (ADR-0738). It is admitted while a turn
   * runs on a placement call's terms, without taking the share (ADR-0745), and like one it does
   * not spend the cycle's provider quantum, since one turn's judgment and its checks are several
   * calls made one at a time.
   */
  turnRejudge?: boolean;
  /**
   * The ADR-0561 cross-check of the owner rule this turn's assessment planned. It is admitted
   * while a turn runs on a placement call's terms and does not spend the cycle's provider quantum,
   * so the rule settles in the cycle that assessed it instead of waiting for a second share
   * behind which every later owner turn queues (ADR-0755). Each assessment gets at most one.
   */
  crossCheck?: boolean;
  /**
   * The ADR-0467 assessment of one queued owner turn. The host's one foreground share,
   * split between every repository and every class, gave owner turns fewer calls than they
   * arrive, so the queue only grew. It is admitted while a turn runs on a placement call's terms
   * and does not spend the cycle's provider quantum; capture's own budgets (four a cycle, twelve
   * an hour, sixty a day) bound it instead (ADR-0787).
   */
  ownerTurnAssessment?: boolean;
  /**
   * One question about a new decision record and older ones (ADR-0928). Its answer has to reach the
   * agent before the decision merges, so it is admitted while a turn runs on a placement call's
   * terms and does not spend the cycle's provider quantum; the comparison's own budgets bound it.
   */
  decisionComparison?: boolean;
}

/** How a call is admitted and measured, before what it reads names it. */
type GovernedCallTerms = Omit<GovernedCallIdentity, "captureId">;

/** The admission purpose of a call made outside the share, or none for a share call. */
function outsideSharePurpose(call: GovernedCallTerms): OutsideSharePurpose | undefined {
  if (call.placement === true) return "owner_rule_placement";
  if (call.turnRejudge === true) return "owner_rule_turn_rejudge";
  if (call.crossCheck === true) return "owner_rule_cross_check";
  if (call.ownerTurnAssessment === true) return "owner_turn_assessment";
  if (call.decisionComparison === true) return "decision_comparison";
  return undefined;
}

type CatalogEntries = ReadonlyArray<{ path: string; contentHash: string; excerpt: string }>;

/** What a governed call sends and the catalog it records as context. */
interface GovernedCallInputs {
  catalogEntries: CatalogEntries;
  sourceRevision: string;
  request(): Promise<ProviderJsonRequest>;
}

/** A prepared call's inputs, with the capture ID that names the call by what was read. */
interface PreparedCallInputs extends GovernedCallInputs {
  captureId: string;
}

/**
 * One governed no-capability call: background spend needs the reviewed convergence delegation,
 * the shared host admission, and an unpaused provider. The adapter gives the provider no tools;
 * owner and agent turn text reach it only through process stdin and are not retained. Each call
 * runs in a fresh provider session, so a second call is independent of the first (ADR-0561).
 */
export async function runGovernedCaptureCall(
  input: GovernedCall & GovernedCallInputs,
): Promise<InstructionCaptureAssessmentCall> {
  const {
    catalogEntries,
    sourceRevision,
    request,
    call: { captureId, ...terms },
    ...rest
  } = input;
  return runPreparedGovernedCall<never>({
    ...rest,
    call: terms,
    prepare: async () => ({ captureId, catalogEntries, sourceRevision, request }),
  });
}

/**
 * The governed call for inputs that cost a repository read and name the call: `prepare` runs only
 * once the call is admitted, so a deferred call reads nothing. A `prepare` that may return null,
 * when what it read needs no call, releases the admission and sends nothing (pli_d7c085ae).
 */
export function runGovernedCaptureCallOnAdmission<Unneeded extends null = never>(
  input: PreparedGovernedCall<Unneeded>,
): Promise<InstructionCaptureAssessmentCall | Unneeded> {
  return runPreparedGovernedCall(input);
}

interface GovernedCall {
  context: InstructionCaptureContext;
  call: GovernedCallIdentity;
  systemPrompt: string;
}

type PreparedGovernedCall<Unneeded extends null> = Omit<GovernedCall, "call"> & {
  call: GovernedCallTerms;
  prepare(): Promise<PreparedCallInputs | Unneeded>;
};

/**
 * Every governed call passes here, so a deferral is told to the cycle whatever its stage does with
 * the answer: most stages only wait for the next cycle and would lose the reason.
 */
async function runPreparedGovernedCall<Unneeded extends null = never>(
  input: PreparedGovernedCall<Unneeded>,
): Promise<InstructionCaptureAssessmentCall | Unneeded> {
  const call = await admitAndCall(input);
  if (call?.status === "deferred") input.context.noteDeferredCall?.(input.call.stage, call.reason);
  return call;
}

/**
 * The governed call for inputs that cost a repository read: `prepare` runs only once the call is
 * admitted, so a call deferred for the foreground or for capacity reads nothing (pli_97862789).
 */
async function admitAndCall<Unneeded extends null>(
  input: PreparedGovernedCall<Unneeded>,
): Promise<InstructionCaptureAssessmentCall | Unneeded> {
  const purpose = outsideSharePurpose(input.call);
  const outsideQuantum = purpose !== undefined;
  if (
    !outsideQuantum &&
    input.context.providerQuantum !== undefined &&
    input.context.providerQuantum.remaining <= 0
  )
    return { status: "deferred", reason: KNOWLEDGE_TURN_QUANTUM_SPENT };
  let context;
  try {
    context = await admittedBackgroundContext(input.context);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (
      code === "provider_not_admitted" ||
      code === "knowledge_provider_paused" ||
      code === "knowledge_capacity_unavailable" ||
      code === "knowledge_foreground_yield" ||
      code === "knowledge_authority_unavailable"
    )
      return { status: "deferred", reason: code };
    throw error;
  }
  try {
    await knowledgeReviewCallCeiling({
      storage: context.storage,
      provider: context.provider,
      now: context.now,
    });
  } catch {
    return { status: "deferred", reason: "knowledge_authority_unavailable" };
  }
  let admission: Awaited<ReturnType<typeof acquireKnowledgeProviderAdmission>>;
  try {
    admission = await acquireKnowledgeProviderAdmission({
      repositoryRoot: context.storage.paths.repositoryRoot,
      provider: context.provider,
      ...(purpose === undefined ? {} : { purpose }),
      shareClass: "owner_turns",
      liveWorkPending: () => context.liveWorkPending(),
      ...(context.admissionDirectory === undefined
        ? {}
        : { directory: context.admissionDirectory }),
    });
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "knowledge_provider_paused" || code === "knowledge_foreground_yield")
      return { status: "deferred", reason: code };
    throw error;
  }
  if (admission === null) return { status: "deferred", reason: "knowledge_capacity_unavailable" };
  // Admitted work that ends before its call gives a foreground share grant back (pli_d7c085ae).
  let called = false;
  try {
    const inputs = await input.prepare();
    if (inputs === null) return inputs;
    const measured = {
      context,
      call: { ...input.call, captureId: inputs.captureId },
      catalogEntries: inputs.catalogEntries,
      sourceRevision: inputs.sourceRevision,
      admissionObservationHash: admission.observationHash,
    };
    let result: { value: unknown; usage: ProviderJsonUsage | null };
    try {
      called = true;
      if (!outsideQuantum && context.providerQuantum !== undefined)
        context.providerQuantum.remaining -= 1;
      const runner = await createNoCapabilityProviderJsonRunner({
        ...backgroundProviderOptions(context),
        systemPrompt: input.systemPrompt,
        timeoutMs: ASSESSMENT_TIMEOUT_MILLISECONDS,
      });
      const request = await inputs.request();
      result =
        runner.resolveObserved === undefined
          ? { value: await runner.resolve(request, context.signal), usage: null }
          : await runner.resolveObserved(request, context.signal);
    } catch (error) {
      await recordCaptureUsage({ ...measured, usage: null });
      if (error instanceof KnowledgeProviderAvailabilityError) {
        await pauseKnowledgeProviderFailure(context, error);
        return { status: "deferred", reason: "knowledge_provider_paused", attempted: true };
      }
      return { status: "failed" };
    }
    await recordCaptureUsage({ ...measured, usage: result.usage });
    return {
      status: "assessed",
      provider: context.provider,
      value: result.value,
      usage: result.usage,
    };
  } finally {
    await admission.release(called ? undefined : { unused: true });
  }
}

/** What one owner-turn assessment sends, read once its call is admitted. */
export interface InstructionCaptureAssessmentInputs {
  request: InstructionCaptureRequestInput;
  catalogEntries: CatalogEntries;
  sourceRevision: string;
  validatePrecedingWork?(): Promise<boolean>;
}

/**
 * The ADR-0467 assessment of one owner turn through the governed call. `prepare` runs only once
 * the call is admitted, so a turn deferred for the foreground or for capacity reads nothing.
 */
export async function assessInstructionCapture(input: {
  context: InstructionCaptureContext;
  captureId: string;
  prepare(): Promise<InstructionCaptureAssessmentInputs>;
}): Promise<InstructionCaptureAssessmentCall> {
  return runPreparedGovernedCall<never>({
    context: input.context,
    call: {
      runPrefix: "capture",
      turnEventPrefix: "kcap",
      stage: INSTRUCTION_CAPTURE_STAGE,
      ownerTurnAssessment: true,
    },
    systemPrompt: instructionCaptureAssessmentInstruction,
    async prepare() {
      const prepared = await input.prepare();
      return {
        captureId: input.captureId,
        catalogEntries: prepared.catalogEntries,
        sourceRevision: prepared.sourceRevision,
        async request() {
          const captureInput = { ...prepared.request };
          if (
            prepared.validatePrecedingWork &&
            !(await prepared.validatePrecedingWork().catch(() => false))
          )
            delete captureInput.precedingWork;
          if (captureInput.precedingWork !== undefined) {
            const serialized = canonicalJson(captureInput.precedingWork);
            if (sanitizePracticeText(serialized) !== serialized) delete captureInput.precedingWork;
          }
          return instructionCaptureRequest(captureInput);
        },
      };
    },
  });
}
