// ADR-0738, "A session with no next turn", as ADR-0745 changed it: the knowledge resident judges
// a turn its `Stop` left `unchecked`, whether or not a turn runs. While one runs, its calls are
// admitted one at a time outside the foreground share's spacing and never take the share; with
// none running, under the idle two-call limit of ADR-0675. One turn per run, oldest first, and a
// resident cycle runs it until none is due (ADR-0773); a call that is deferred leaves the turn
// unchecked for a later run or the session's next `Stop`, and names why the host held it. An
// entry a `Stop` wrote meanwhile, judged or given `heldBy` or `afterHold`, is never overwritten. A
// turn judged for promises is judged against its agent's records open when it ended (ADR-0747).
// A held turn's correction its second `Stop` left unchecked is judged the same way, in its turn's
// place in the order, and written onto every entry it speaks for at once (ADR-0764).
import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { codexKnowledge } from "@lervo/adapter-codex/knowledge";
import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import { openReadOnlyKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  knowledgeRuleBlock,
  knowledgeRuleJudgedAtStop,
  knowledgeRuleRepositoryWide,
  sha256,
  TURN_PROMISE_REQUIREMENT,
  TURN_PROMISE_REQUIREMENT_ID,
  type OwnerRuleTurnEvidence,
} from "@lervo/repository-knowledge";

import {
  runGovernedCaptureCall,
  type InstructionCaptureAssessmentCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import { readDeliverableKnowledgeRules } from "./knowledge-store-reads.js";
import {
  correctionToJudge,
  heldRuleIds,
  namedCorrections,
  writeJudgedCorrection,
} from "./owner-rule-turn-correction.js";
import {
  readTurnTranscript,
  turnJudgmentEvidence,
  turnJudgmentScope,
} from "./owner-rule-turn-evidence.js";
import {
  judgedTurnEntry,
  judgeOwnerRuleTurn,
  type OwnerRuleTurnAsk,
} from "./owner-rule-turn-judge.js";
import {
  readTurnJudgmentRecord,
  writeTurnJudgments,
  type TurnJudgmentEntry,
} from "./owner-rule-turn-judgments.js";
import { agentOpenWorkRecords } from "./turn-promise-open-work.js";

export const OWNER_RULE_TURN_JUDGMENT_STAGE = "owner_rule_turn_judgment";
/**
 * Judgments the resident attempts on one turn. No `Stop` judges an earlier turn (ADR-0796), so one
 * that keeps failing stays `unchecked`, reads as `unjudged` after a day, and is counted as such.
 */
const RESIDENT_ATTEMPTS = 2;
/**
 * Judgment calls the resident makes for one turn, whatever became of them. A full host or a
 * provider pause can hold the checks back, and the judgment's answer is not kept, so each cycle
 * would judge the turn again; past this many the turn stays `unchecked`, as past its attempts.
 */
const RESIDENT_JUDGE_CALLS = 3;

const readings: ReadonlyMap<string, KnowledgeDeliveryReading> = new Map([
  ["claude", claudeKnowledge],
  ["codex", codexKnowledge],
]);

/** Why the host held a resident call back (ADR-0773), as the governed call names it. */
export type OwnerRuleTurnHold = Extract<
  InstructionCaptureAssessmentCall,
  { status: "deferred" }
>["reason"];

/**
 * `judgments_unreadable`: the record exists and cannot be read, so no turn is judged or written.
 * A `deferred` result names `hold` when the host held a call back; without it the judgment ran
 * and did not settle, or a `Stop` changed the entry meanwhile.
 */
export type OwnerRuleTurnRejudgeResult =
  | { status: "idle" | "unavailable" | "judgments_unreadable" }
  | { status: "judged"; turnKey: string }
  | { status: "deferred"; turnKey: string; hold?: OwnerRuleTurnHold };

/** One resident call's answer: `deferred` when the host held it back, `attempted` when it ran. */
export type OwnerRuleTurnResidentAnswer =
  | { status: "answered"; value: unknown }
  | { status: "failed" }
  | { status: "deferred"; hold?: OwnerRuleTurnHold };

export type OwnerRuleTurnResidentAsk = (
  entry: TurnJudgmentEntry,
  call: Parameters<OwnerRuleTurnAsk>[0],
) => Promise<OwnerRuleTurnResidentAnswer>;

/** The resident's call: governed by the delegation, the host admission, and the budget. */
function governedAsk(context: InstructionCaptureContext): OwnerRuleTurnResidentAsk {
  return async (entry, { stage, systemPrompt, request }) => {
    const key = sha256(canonicalJson([entry.turnKey, stage, canonicalJson(request)]));
    const call = await runGovernedCaptureCall({
      context,
      call: {
        captureId: `kcap_${key.slice(7, 31)}`,
        runPrefix: stage === "judge" ? "turnjudge" : "turncheck",
        turnEventPrefix: "ktjg",
        stage: OWNER_RULE_TURN_JUDGMENT_STAGE,
        turnRejudge: true,
      },
      systemPrompt,
      catalogEntries: [],
      sourceRevision: entry.turnDigest,
      request: async () => request,
    });
    if (call.status === "assessed") return { status: "answered", value: call.value };
    return call.status === "deferred"
      ? { status: "deferred", hold: call.reason }
      : { status: "failed" };
  };
}

type DeliverableRule = Parameters<typeof knowledgeRuleRepositoryWide>[0];

/**
 * The rules a turn is judged against again: those it recorded, or, when it recorded none, the
 * rules for every action its `Stop` would have given the judge (ADR-0743, as ADR-0798 applies it
 * here): `acted` is whether the turn ran a consequential action or a write, which delivered every
 * rule for every action to a call. And `also`, the rules a correction is judged against beside
 * them.
 */
export function rulesJudgedAgain<Rule extends DeliverableRule>(
  rules: readonly Rule[],
  entry: Pick<TurnJudgmentEntry, "rules">,
  also: readonly string[],
  acted: boolean,
): Rule[] {
  const recorded = new Set(entry.rules.map((rule) => rule.ruleId));
  const named = new Set(also);
  return rules.filter(
    (rule) =>
      named.has(rule.ruleId) ||
      (recorded.size === 0
        ? knowledgeRuleRepositoryWide(rule) && knowledgeRuleJudgedAtStop(rule.enforcement, acted)
        : recorded.has(rule.ruleId)),
  );
}

async function recordedRules(
  repositoryRoot: string,
  entry: TurnJudgmentEntry,
  also: readonly string[],
  acted: boolean,
) {
  const storage = await openReadOnlyKnowledgeStoreStorage(repositoryRoot);
  try {
    const { rules } = await readDeliverableKnowledgeRules(storage, repositoryRoot);
    return rulesJudgedAgain(rules, entry, also, acted).map((rule) => ({
      ruleId: rule.ruleId,
      contentHash: rule.contentHash,
      text: knowledgeRuleBlock(rule),
    }));
  } finally {
    await storage.close();
  }
}

/**
 * ADR-0747: the records a promise of the turn's agent is judged against, open when the turn ended,
 * when its turn is judged for promises: one that recorded the requirement, or recorded no rule and
 * names its agent.
 * `skip`: the turn is not judged for promises. A store that cannot be read throws.
 */
function promiseWork(
  entry: TurnJudgmentEntry,
  records: (agentId: string, endedAt: string) => OwnerRuleTurnEvidence["openWork"] | null,
  target: ResidentTarget,
): OwnerRuleTurnEvidence["openWork"] | "skip" {
  const recorded =
    entry.rules.length === 0
      ? entry.agentId !== null
      : [...entry.rules.map((rule) => rule.ruleId), ...target.also].includes(
          TURN_PROMISE_REQUIREMENT_ID,
        );
  if (!recorded || entry.agentId === null) return "skip";
  return records(entry.agentId, target.endedAt) ?? "skip";
}

/**
 * What one cycle judges: an unchecked turn over the stretch its entry records, or a held turn's
 * unchecked correction over the stretch its second `Stop` read, against the rules of the turn and
 * those its hold named (`also`), as that `Stop` judged it. `named` are the earlier entries whose
 * `afterHold` that `Stop` wrote.
 */
type ResidentTarget = {
  entry: TurnJudgmentEntry;
  range: { path: string; start: number; end: number };
  also: string[];
  endedAt: string;
  attempts: number;
  judgeCalls: number;
} & ({ kind: "turn" } | { kind: "correction"; named: TurnJudgmentEntry[] });

/** The oldest turn or correction a cycle can judge, a turn's own judgment before its correction. */
function residentTarget(entries: readonly TurnJudgmentEntry[]): ResidentTarget | null {
  const within = (attempts = 0, calls = 0) =>
    attempts < RESIDENT_ATTEMPTS && calls < RESIDENT_JUDGE_CALLS;
  for (const entry of entries) {
    if (readings.get(entry.provider)?.turnMessages === undefined) continue;
    if (
      entry.status === "unchecked" &&
      entry.transcript !== null &&
      within(entry.residentAttempts, entry.residentJudgeCalls)
    )
      return {
        kind: "turn",
        entry,
        range: entry.transcript,
        also: [],
        endedAt: entry.at,
        attempts: entry.residentAttempts ?? 0,
        judgeCalls: entry.residentJudgeCalls ?? 0,
      };
    const correction = correctionToJudge(entry);
    if (correction !== null && within(correction.residentAttempts, correction.residentJudgeCalls))
      return {
        kind: "correction",
        entry,
        named: namedCorrections(entries, entry.turnKey),
        range: correction.transcript,
        also: heldRuleIds(entries, entry.turnKey),
        endedAt: correction.at,
        attempts: correction.residentAttempts ?? 0,
        judgeCalls: correction.residentJudgeCalls ?? 0,
      };
  }
  return null;
}

export async function runOwnerRuleTurnRejudgeCycle(
  context: InstructionCaptureContext,
  /**
   * Test seams: the provider call, the rules a turn is judged against, and an agent's open work
   * records (null where the repository keeps none).
   */
  options: {
    ask?: OwnerRuleTurnResidentAsk;
    rules?: typeof recordedRules;
    openWork?: (agentId: string, endedAt: string) => OwnerRuleTurnEvidence["openWork"] | null;
  } = {},
): Promise<OwnerRuleTurnRejudgeResult> {
  const root = context.storage.paths.repositoryRoot;
  const now = context.now();
  const record = await readTurnJudgmentRecord(root, now);
  if (record.status === "unreadable") return { status: "judgments_unreadable" };
  const target = residentTarget(record.entries);
  if (target === null) return { status: "idle" };
  const { entry, range } = target;
  const reading = readings.get(entry.provider)!;
  const transcript = await readTurnTranscript(range.path, range.start, range.end);
  const scope = turnJudgmentScope({ reading, transcript, executionRoot: root });
  const acted = scope.everyRule || scope.triggers.length > 0;
  const repositoryRules = await (options.rules ?? recordedRules)(
    root,
    entry,
    target.also,
    acted,
  ).catch(() => null);
  let openWork: OwnerRuleTurnEvidence["openWork"] | "skip" | null;
  try {
    openWork = promiseWork(
      entry,
      options.openWork ??
        ((agentId, endedAt) => agentOpenWorkRecords(context.storage, agentId, endedAt)),
      target,
    );
  } catch {
    openWork = null;
  }
  if (transcript === null || repositoryRules === null || openWork === null)
    return { status: "unavailable" };
  const rules =
    openWork === "skip" ? repositoryRules : [...repositoryRules, TURN_PROMISE_REQUIREMENT];
  const residentAsk = options.ask ?? governedAsk(context);
  let deferred = false;
  let hold: OwnerRuleTurnHold | undefined;
  let judged = false;
  const ask: OwnerRuleTurnAsk = async (call) => {
    if (deferred) return { status: "failed", reason: "call_failed" };
    const answer = await residentAsk(entry, call);
    if (answer.status === "answered") {
      if (call.stage === "judge") judged = true;
      return answer;
    }
    if (answer.status === "deferred") {
      deferred = true;
      hold = answer.hold;
    }
    return { status: "failed", reason: "call_failed" };
  };
  // One call at a time: the host admits one call per repository, so parallel checks would be
  // held back and the turn never finished. Its calls are outside the cycle's provider quantum.
  const judgment = await judgeOwnerRuleTurn({
    rules,
    evidence: turnJudgmentEvidence({
      reading,
      transcript,
      lastMessage: null,
      executionRoot: root,
      openWork: openWork === "skip" ? [] : openWork,
    }),
    ask,
    checks: "sequential",
  });
  const finished = context.now();
  // The entry is written only as the cycle read it: a `Stop` may have judged the turn, or added a
  // hold's `heldBy` or a second `Stop`'s `afterHold` to it, while the calls ran. Then the result
  // is dropped and a later cycle reads the entry again, so nothing another writer recorded is lost.
  const write = (written: TurnJudgmentEntry) =>
    writeTurnJudgments(root, [written], { now: finished, waitMs: 2_000, readAs: [entry] });
  // A call the host held back, because the host was full or the provider paused, is no attempt:
  // the turn waits as it was for a later cycle. A judgment that ran and did not finish spends one.
  const judgeCalls = target.judgeCalls + (judged ? 1 : 0);
  const held = hold === undefined ? {} : { hold };
  if (target.kind === "correction") {
    const result = { judgment, end: transcript.end, basis: "turn" as const };
    const written = await writeJudgedCorrection(root, {
      holder: entry,
      named: target.named,
      result,
      deferred,
      attempts: target.attempts,
      judgeCalls,
      finished,
    });
    return written.status === "deferred" && deferred ? { ...written, ...held } : written;
  }
  if (deferred) {
    // The judgment ran and its checks were held back: count the call, so it is not repeated
    // without bound.
    if (judged)
      await write({ ...entry, updatedAt: finished.toISOString(), residentJudgeCalls: judgeCalls });
    return { status: "deferred", turnKey: entry.turnKey, ...held };
  }
  const settled = judgedTurnEntry(
    entry,
    rules,
    {
      judgment,
      end: transcript.end,
      basis: "turn",
    },
    { provider: context.provider, model: null },
    finished,
  );
  const attempted =
    settled.status === "judged"
      ? settled
      : {
          ...settled,
          residentAttempts: target.attempts + 1,
          residentJudgeCalls: judgeCalls,
        };
  const written = await write(attempted);
  return written.length === 1 && settled.status === "judged"
    ? { status: "judged", turnKey: entry.turnKey }
    : { status: "deferred", turnKey: entry.turnKey };
}
