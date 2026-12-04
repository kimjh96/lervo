import { openProjectStorage } from "@lervo/project-storage";
import {
  createDurableInstructionCandidate,
  createDurableInstructionPlan,
  durableInstructionCatalogDigest,
  catalogRuleTexts,
  generatedRuleReader,
  sha256,
  storeDurableInstructionCandidate,
  wholeReplacedRuleTexts,
  type DurableInstructionCandidateInspection,
} from "@lervo/repository-knowledge";
import {
  clearHeldOwnerRule,
  heldOwnerRuleClosure,
  holdOwnerRule,
  proposedOwnerRule,
  type ProposedOwnerRule,
  requestKnowledgeResidentCycle,
  enqueueInstructionCapture,
  instructionCandidateApplyAuthority,
  readStoreInstructionPlanning,
  recordRuleSource,
  rulesSaidLater,
} from "@lervo/repository-knowledge-runtime";

import { applyDurableInstructionCandidate } from "./durable-instruction-apply.js";
import {
  checkFidelity,
  laterRuleTexts,
  ownerSaidAt,
  ruleText,
  type RefusedRestatement,
} from "./durable-instruction-fidelity.js";
import type { OwnerRuleWords } from "./durable-instruction-owner-words.js";
import { groundDurableInstructionRequest } from "./durable-instruction-grounding.js";
import { inspectInstructionCatalog } from "./instruction-catalog.js";
import { collectLocalKnowledgeSources } from "./knowledge-sources.js";
import type { CliServices } from "./types.js";
import { verifiedCurrentWorkstream } from "./workstream-services.js";

export function catalogDigest(
  catalog: Awaited<ReturnType<typeof inspectInstructionCatalog>>,
): string {
  return durableInstructionCatalogDigest(catalog.semanticCatalog.canonicalInstructions.entries);
}

/**
 * ADR-0561 intake outcomes. `applied` and `current`: the rule is in place. `stored`: the rule is
 * stored and the resident (or the Hub convergence owner) applies it. `queued`: grounding or the
 * fidelity check could not finish, so the owner's words wait in the private capture queue and are
 * retried in the background until stored. `held`: the owner's words do not confirm the rule, so it is
 * not in force and stays visible. `ignored` and `workstream`: the request states no
 * repository-long rule. `not_stored`: the background queue refused the request, or it names no words
 * the owner said.
 */
export interface DurableInstructionIntakeResult {
  schemaVersion: 1;
  status:
    "applied" | "current" | "stored" | "held" | "queued" | "ignored" | "workstream" | "not_stored";
  planId: string | null;
  reasonIds: string[];
  ruleId: string | null;
  targetPath: string | null;
  replacedPaths: string[];
  /** Rules the classifier called replaced that this rule neither declares nor names; they stay. */
  heldReplacementPaths: string[];
  /** How the stored text was shown to match the owner's words. */
  fidelity: "cross_checked" | null;
  commitHash: string | null;
  captureId: string | null;
  candidate: DurableInstructionCandidateInspection | null;
}

type IntakeServices = Pick<CliServices, "groundProductionRequest" | "crossCheckDurableInstruction">;

const EMPTY = {
  schemaVersion: 1 as const,
  planId: null,
  ruleId: null,
  targetPath: null,
  replacedPaths: [],
  heldReplacementPaths: [],
  fidelity: null,
  commitHash: null,
  captureId: null,
  candidate: null,
};

/** Keeps a rule the owner's words do not confirm visible; nothing is stored or in force. */
async function holdUnconfirmed(input: {
  repositoryRoot: string;
  proposed: ProposedOwnerRule;
  reasonIds: string[];
  now: Date;
}): Promise<DurableInstructionIntakeResult> {
  const captureId = await holdOwnerRule(input.repositoryRoot, input);
  const reasonIds = [...new Set(input.reasonIds)].sort();
  if (captureId === null)
    return { ...EMPTY, status: "not_stored", reasonIds: [...reasonIds, "held_rules_full"] };
  // ADR-0710: a review closed this rule before, such as one a stored rule covers; it is not held again.
  const closed = await heldOwnerRuleClosure(input.repositoryRoot, input.proposed);
  return closed === null
    ? { ...EMPTY, status: "held", reasonIds, captureId }
    : { ...EMPTY, status: "not_stored", reasonIds: [...reasonIds, closed.reasonId], captureId };
}

/**
 * Later words win by when the owner said them: a rule from older words never replaces a rule the
 * owner stated since, nor stays in force beside it. It is held instead.
 */
async function laterWordsKept(
  input: { repositoryRoot: string; owner: OwnerRuleWords; proposed: ProposedOwnerRule; now: Date },
  plan: { reasonIds: string[]; replacedPaths: string[]; heldReplacementPaths: string[] },
): Promise<DurableInstructionIntakeResult | null> {
  const replaces = [...plan.replacedPaths, ...plan.heldReplacementPaths];
  const later = await rulesSaidLater(input.repositoryRoot, replaces, ownerSaidAt(input.owner));
  if (later.length === 0) return null;
  return holdUnconfirmed({ ...input, reasonIds: [...plan.reasonIds, "later_owner_words_kept"] });
}

/**
 * The request names no words of the owner's, so it is no owner rule. Without quotes the agent only
 * has to add them; a quote no kept turn holds may be a rule the owner did state, so it stays held.
 */
export async function refusedDurableInstruction(input: {
  repositoryRoot: string;
  request: string;
  reasonId: "owner_words_missing" | "owner_words_not_found";
  now: Date;
}): Promise<DurableInstructionIntakeResult> {
  return input.reasonId === "owner_words_missing"
    ? { ...EMPTY, status: "not_stored", reasonIds: [input.reasonId] }
    : holdUnconfirmed({
        ...input,
        proposed: proposedOwnerRule(input.request),
        reasonIds: [input.reasonId],
      });
}

/** Keeps the owner's words for the background capture path, which retries until it stores them. */
async function queueForBackground(input: {
  repositoryRoot: string;
  provider: "codex" | "claude";
  owner: OwnerRuleWords;
  proposed: ProposedOwnerRule;
  now: Date;
  reasonIds: string[];
}): Promise<DurableInstructionIntakeResult> {
  const queued = await enqueueInstructionCapture({
    repositoryRoot: input.repositoryRoot,
    source: "terminal_prompt",
    provider: input.provider,
    ownerTurn: input.owner.text,
    precedingAgentTurn: input.owner.precedingAgentTurn,
    retained: true,
    // Its quotes were found in the owner's kept turns, so the text is the owner's own.
    ownerVerified: true,
    messageIds: input.owner.turns.flatMap(({ messageId }) =>
      messageId === null ? [] : [messageId],
    ),
    proposedRule: input.proposed,
    now: input.now,
  });
  // ADR-0606: the queue appends no event, so the resident is asked to look at it.
  if (queued.status !== "skipped") await requestKnowledgeResidentCycle(input.repositoryRoot);
  if (queued.status === "skipped")
    return { ...EMPTY, status: "not_stored", reasonIds: [...input.reasonIds, queued.reason] };
  const waits = queued.status === "already_queued" && queued.waitsForRoom === true;
  return {
    ...EMPTY,
    status: "queued",
    reasonIds: waits ? [...input.reasonIds, "held_rules_full"] : input.reasonIds,
    captureId: queued.captureId,
  };
}

/** What one grounding of the rule needs, the same for both attempts. */
interface IntakeAttemptContext {
  input: Parameters<typeof intakeDurableInstruction>[0];
  catalog: Awaited<ReturnType<typeof inspectInstructionCatalog>>;
  projectId: string;
  store: Awaited<ReturnType<typeof readStoreInstructionPlanning>>;
  currentWorkstream: { workstreamId: string; revision: number } | null;
  quoted: boolean;
}

/**
 * Grounds, plans, and checks the rule once: either a final result, what to store, or the check's
 * reasons for one more grounding of the owner's words.
 */
async function groundPlanAndCheck(ctx: IntakeAttemptContext, refused: RefusedRestatement | null) {
  const { input, catalog, store, currentWorkstream, quoted } = ctx;
  const refusedFor = refused?.refusedFor ?? null;
  const grounding = await groundDurableInstructionRequest({
    request: quoted ? input.owner.quotes.join("\n") : input.request,
    ...(quoted ? { precedingAgentTurn: input.owner.precedingAgentTurn } : {}),
    ...(refusedFor === null ? {} : { refusedFor }),
    provider: input.provider,
    currentWorkstream:
      currentWorkstream === null
        ? null
        : {
            workstreamId: currentWorkstream.workstreamId,
            revision: currentWorkstream.revision,
          },
    semanticCatalog: catalog.semanticCatalog,
    services: input.services,
  });
  const { title, statement } = grounding.durableInstruction;
  const proposed: ProposedOwnerRule =
    title === null || statement === null ? proposedOwnerRule(input.request) : { title, statement };
  const background = async (reasonIds: string[]) => ({
    result: await queueForBackground({
      ...input,
      proposed,
      reasonIds: [...new Set(reasonIds)].sort(),
    }),
  });
  // The same text again would get the same answer, and words the first grounding called a rule do
  // not stop being one on the second: either way it is held as the check refused it, never dropped.
  if (
    refused !== null &&
    (grounding.failed ||
      grounding.durableInstruction.disposition !== "canonical" ||
      ruleText(grounding.durableInstruction) === refused.text)
  )
    return {
      result: await holdUnconfirmed({
        ...input,
        proposed: refused.proposed,
        reasonIds: refused.reasonIds,
      }),
    };
  if (grounding.failed) return await background(grounding.durableInstruction.reasonIds);
  let plan: Awaited<ReturnType<typeof createDurableInstructionPlan>>;
  try {
    plan = await createDurableInstructionPlan({
      repositoryRoot: input.repositoryRoot,
      projectId: ctx.projectId,
      requestDigest: sha256(input.request),
      resolverResultDigest: grounding.resolverResultDigest,
      instruction: grounding.durableInstruction,
      // A restated inactive rule plans as ready, so it is stored and reactivated, not current.
      ...(store === null ? {} : { readRule: store.readRule, readTarget: store.readTarget }),
    });
  } catch (error) {
    // Unusable rule text is retried in the background instead of dropping the owner's rule.
    if (!(error instanceof TypeError)) throw error;
    return await background([...grounding.durableInstruction.reasonIds, "rule_text_invalid"]);
  }
  if (plan.status === "ignored" || plan.status === "workstream")
    return {
      result: { ...EMPTY, status: plan.status, planId: plan.planId, reasonIds: plan.reasonIds },
    };
  if (plan.status === "ungrounded") return await background(plan.reasonIds);
  const later = await laterWordsKept({ ...input, proposed }, plan);
  if (later !== null) return { result: later };
  const fidelity = await checkFidelity({
    provider: input.provider,
    owner: input.owner,
    instruction: grounding.durableInstruction,
    replaces: await wholeReplacedRuleTexts(
      plan.replacedPaths,
      store?.readRule ?? generatedRuleReader(input.repositoryRoot),
      catalogRuleTexts(catalog),
    ),
    laterRules: await laterRuleTexts(input, catalogRuleTexts(catalog)),
    services: input.services,
  });
  if (!("reasonId" in fidelity)) return { grounding, plan, proposed, fidelity };
  const reasonIds = [...plan.reasonIds, fidelity.reasonId, ...(fidelity.checkReasonIds ?? [])];
  // As capture does (ADR-0561), owner words restated with what the check refused are restated
  // once more, with the check's reasons, before the rule is held.
  if (quoted && refused === null && fidelity.reasonId === "cross_check_disagreed")
    return {
      refused: {
        refusedFor: fidelity.checkReasonIds ?? [],
        text: ruleText(grounding.durableInstruction),
        proposed,
        reasonIds,
      },
    };
  return fidelity.reasonId === "cross_check_disagreed" ||
    fidelity.reasonId === "later_owner_words_kept"
    ? { result: await holdUnconfirmed({ ...input, proposed, reasonIds }) }
    : await background(reasonIds);
}

/**
 * ADR-0561: an explicit owner rule is always stored and applied. Its risk, operation, conflict,
 * confidence, and scope are classification only; the one check is that the stored text matches
 * what the owner said: `owner`, never the request an agent wrote. Nothing returns to the owner for
 * review.
 */
export async function intakeDurableInstruction(input: {
  repositoryRoot: string;
  provider: "codex" | "claude";
  request: string;
  /** The owner's own words the rule must match. */
  owner: OwnerRuleWords;
  now: Date;
  services: IntakeServices;
}): Promise<DurableInstructionIntakeResult> {
  const supplementalSources = await collectLocalKnowledgeSources(input.repositoryRoot);
  const catalog = await inspectInstructionCatalog({
    repositoryRoot: input.repositoryRoot,
    supplementalSources,
  });
  const storage = await openProjectStorage(input.repositoryRoot);
  let candidate: DurableInstructionCandidateInspection;
  let stored: DurableInstructionIntakeResult;
  try {
    const currentWorkstream = await verifiedCurrentWorkstream(storage);
    // An agent's request is never the owner's words, so the rule is classified and written from
    // the sentences it quotes, with the reply they answered (pli_63203b82). An agent's report of
    // them ("the owner wants …") was refused as a description, and its rewording carried into the
    // rule. A person at a terminal states the rule as the request itself.
    const quoted = input.owner.quotes.length > 0;
    // ADR-0687: once the store holds the owner rules, the statement is planned against them.
    const store = await readStoreInstructionPlanning(input.repositoryRoot);
    const context: IntakeAttemptContext = {
      input,
      catalog,
      projectId: storage.manifest.projectId,
      store,
      currentWorkstream:
        currentWorkstream === null
          ? null
          : { workstreamId: currentWorkstream.workstreamId, revision: currentWorkstream.revision },
      quoted,
    };
    let step = await groundPlanAndCheck(context, null);
    if ("refused" in step) step = await groundPlanAndCheck(context, step.refused);
    if ("result" in step) return step.result;
    if ("refused" in step) throw new Error("A restated owner rule is checked at most twice.");
    const { grounding, plan, proposed, fidelity } = step;
    stored = {
      ...EMPTY,
      status: "stored",
      planId: plan.planId,
      reasonIds: plan.reasonIds,
      ruleId: plan.ruleId,
      targetPath: plan.targetPath,
      replacedPaths: plan.replacedPaths,
      heldReplacementPaths: plan.heldReplacementPaths,
      fidelity: fidelity.fidelity,
    };
    if (plan.status === "current") {
      await clearHeldOwnerRule(input.repositoryRoot, proposed);
      return { ...stored, status: "current" };
    }
    candidate = await storeDurableInstructionCandidate({
      repositoryRoot: input.repositoryRoot,
      candidate: createDurableInstructionCandidate({
        plan,
        provider: input.provider,
        sourceSnapshotId: catalog.sourceSnapshotId,
        instruction: grounding.durableInstruction,
        now: input.now,
        instructionCatalogDigest: catalogDigest(catalog),
      }),
    });
    await recordRuleSource(input.repositoryRoot, {
      ruleId: candidate.ruleId,
      statement: grounding.durableInstruction.statement ?? "",
      exceptions: grounding.durableInstruction.exceptions,
      turns: input.owner.turns,
      quotes: input.owner.quotes,
      now: input.now,
    });
    // Only now is the rule kept elsewhere; a held item cleared before it could be lost with it.
    await clearHeldOwnerRule(input.repositoryRoot, proposed);
  } finally {
    await storage.close();
  }
  // ADR-0606: a stored candidate the command cannot apply here waits for the resident.
  await requestKnowledgeResidentCycle(input.repositoryRoot);
  if ((await instructionCandidateApplyAuthority(input.repositoryRoot)).status !== "owner_elsewhere")
    try {
      const applied = await applyDurableInstructionCandidate({
        repositoryRoot: input.repositoryRoot,
        candidateId: candidate.candidateId,
        now: input.now,
      });
      return {
        ...stored,
        status: applied.status,
        planId: applied.planId,
        replacedPaths: applied.replacedPaths,
        heldReplacementPaths: applied.heldReplacementPaths,
        commitHash: applied.commitHash,
      };
    } catch {
      // The stored candidate stays; the resident's next cycle applies it.
      return { ...stored, candidate, reasonIds: [...stored.reasonIds, "apply_deferred"] };
    }
  return { ...stored, candidate };
}
