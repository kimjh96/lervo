// Stores a captured statement its cross-check agreed with. Two checks come first: whether a rule
// from the same words already states it (ADR-0979), and whether it reverses or repeats a rule it
// holds (ADR-0782). Each asks a model, so another writer can store a rule meanwhile; the first
// check looks again, for free when nothing came, until nothing was asked since its last look.
import {
  canonicalJson,
  createDurableInstructionPlan,
  SAME_WORDS_UNCHECKED,
  sha256,
  type DurableInstructionPlan,
  type GroundedDurableInstruction,
} from "@lervo/repository-knowledge";

import {
  checkCapturedHeldReplacements,
  type CapturedHeldCheck,
} from "./instruction-capture-held-check.js";
import { capturedRuleAsk } from "./instruction-capture-rule-ask.js";
import { settleSameWordsRule } from "./instruction-capture-same-words.js";
import type { InstructionCaptureState } from "./instruction-capture-state.js";
import { storeCheckedInstruction } from "./instruction-capture-stored-candidate.js";
import { readStoreInstructionPlanning, storePlanReaders } from "./instruction-store-planning.js";

const SAME_WORDS_CHECK = {
  keyLabel: "same_words",
  runPrefix: "samewords",
  turnEventPrefix: "ksam",
  stage: "owner_rule_same_words_check",
} as const;

type AgreedInstruction = Omit<Parameters<typeof storeCheckedInstruction>[0], "checked"> & {
  state: InstructionCaptureState;
  /** The attempts of an ordinary turn end here: its statement is settled now or dropped. */
  lastAttempt: boolean;
};

type CheckedHeld = Extract<CapturedHeldCheck, { status: "checked" }>;

type AgreedOutcome =
  | Awaited<ReturnType<typeof storeCheckedInstruction>>
  /** ADR-0979: this rule from the same words already states it, so nothing was stored. */
  | { statedBy: string }
  | "retry"
  | { deferred: string };

/** Plans the statement again, against the rules as they are now. */
async function replanned(
  { context, capture, assessment }: AgreedInstruction,
  instruction: GroundedDurableInstruction,
): Promise<DurableInstructionPlan> {
  const root = context.storage.paths.repositoryRoot;
  return createDurableInstructionPlan({
    repositoryRoot: root,
    projectId: context.storage.manifest.projectId,
    requestDigest: capture.promptDigest,
    resolverResultDigest: sha256(canonicalJson(assessment)),
    instruction,
    // Only a statement is planned again here, never a restatement of a stored rule's words.
    ...storePlanReaders(await readStoreInstructionPlanning(root), "said_now"),
  });
}

export async function storeAgreedInstruction(input: AgreedInstruction): Promise<AgreedOutcome> {
  const { context, capture, catalog, state } = input;
  const root = context.storage.paths.repositoryRoot;
  const call = {
    context,
    captureId: capture.captureId,
    sourceRevision: catalog.sourceSnapshotId,
  };
  const seen = new Set<string>();
  let { instruction, plan, check } = input;
  let judgedPlan: DurableInstructionPlan | null = null;
  let decided: CheckedHeld | null = null;
  // A restatement comes from the very words of the rule it replaces (ADR-0809).
  let comparing = input.restates === undefined;
  for (;;) {
    if (comparing) {
      const asked = capturedRuleAsk(call, SAME_WORDS_CHECK);
      const settled = await settleSameWordsRule({
        repositoryRoot: root,
        turns: input.turns,
        instruction,
        plan,
        replan: (next) => replanned(input, next),
        seen,
        ask: asked.ask,
      });
      state.budget.tokensToday += asked.tokens();
      if (settled.status === "stated") return { statedBy: settled.ruleId };
      if (settled.status === "deferred") return { deferred: asked.deferredReason() };
      if (settled.status === "failed") {
        // The check only avoids a duplicate, which can be ended later. A dropped rule is lost.
        if (!input.lastAttempt) return "retry";
        comparing = false;
        plan = { ...plan, reasonIds: [...plan.reasonIds, SAME_WORDS_UNCHECKED] };
        // The candidate goes when the rule applies; the check kept beside the rule stays readable.
        check = { ...check, reasonIds: [...check.reasonIds, SAME_WORDS_UNCHECKED] };
      } else ({ instruction, plan } = settled);
    }
    if (judgedPlan === plan) break;
    const store = await readStoreInstructionPlanning(root);
    const checked = await checkCapturedHeldReplacements({
      ...call,
      plan,
      store,
      ...(input.restates === undefined ? {} : { restates: input.restates }),
    });
    if (checked?.status === "deferred") return { deferred: checked.reason };
    if (checked !== null) state.budget.tokensToday += checked.tokens;
    judgedPlan = plan;
    decided = checked;
    if (checked === null) break;
  }
  return storeCheckedInstruction({ ...input, instruction, plan, check, checked: decided });
}
