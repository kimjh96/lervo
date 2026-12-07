// ADR-0738, "A session with no next turn", as ADR-0745 changed it: the knowledge resident judges
// a turn its `Stop` left `unchecked`, whether or not a turn runs. While one runs, its calls are
// admitted one at a time outside the foreground share's spacing and never take the share; with
// none running, under the idle two-call limit of ADR-0675. One turn per cycle, oldest first; a
// call that is deferred leaves it unchecked for a later cycle or the session's next `Stop`, and an
// entry a `Stop` wrote meanwhile, judged or given `heldBy` or `afterHold`, is never overwritten. A
// turn judged for promises is judged against its agent's records open when it ended (ADR-0747).
import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { codexKnowledge } from "@lervo/adapter-codex/knowledge";
import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import { openReadOnlyKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  knowledgeRuleBlock,
  knowledgeRuleRepositoryWide,
  sha256,
  TURN_PROMISE_REQUIREMENT,
  TURN_PROMISE_REQUIREMENT_ID,
  type OwnerRuleTurnEvidence,
} from "@lervo/repository-knowledge";

import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import { readDeliverableKnowledgeRules } from "./knowledge-store-reads.js";
import { readTurnTranscript, turnJudgmentEvidence } from "./owner-rule-turn-evidence.js";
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
/** Judgments the resident attempts on one turn; one that keeps failing waits for its Stop. */
const RESIDENT_ATTEMPTS = 2;
/**
 * Judgment calls the resident makes for one turn, whatever became of them. A full host or a
 * provider pause can hold the checks back, and the judgment's answer is not kept, so each cycle
 * would judge the turn again; past this many the turn is left to its session's next `Stop`.
 */
const RESIDENT_JUDGE_CALLS = 3;

const readings: ReadonlyMap<string, KnowledgeDeliveryReading> = new Map([
  ["claude", claudeKnowledge],
  ["codex", codexKnowledge],
]);

/** `judgments_unreadable`: the record exists and cannot be read, so no turn is judged or written. */
export type OwnerRuleTurnRejudgeResult =
  | { status: "idle" | "unavailable" | "judgments_unreadable" }
  | { status: "judged" | "deferred"; turnKey: string };

/** One resident call's answer: `deferred` when the host held it back, `attempted` when it ran. */
export type OwnerRuleTurnResidentAnswer =
  { status: "answered"; value: unknown } | { status: "failed" } | { status: "deferred" };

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
    return call.status === "deferred" ? { status: "deferred" } : { status: "failed" };
  };
}

/** The rules a turn is judged against again: those it recorded, or every rule for every action. */
async function recordedRules(repositoryRoot: string, entry: TurnJudgmentEntry) {
  const storage = await openReadOnlyKnowledgeStoreStorage(repositoryRoot);
  try {
    const { rules } = await readDeliverableKnowledgeRules(storage, repositoryRoot);
    const recorded = new Set(entry.rules.map((rule) => rule.ruleId));
    return rules
      .filter((rule) =>
        recorded.size === 0 ? knowledgeRuleRepositoryWide(rule) : recorded.has(rule.ruleId),
      )
      .map((rule) => ({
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
): OwnerRuleTurnEvidence["openWork"] | "skip" {
  const recorded =
    entry.rules.length === 0
      ? entry.agentId !== null
      : entry.rules.some((rule) => rule.ruleId === TURN_PROMISE_REQUIREMENT_ID);
  if (!recorded || entry.agentId === null) return "skip";
  return records(entry.agentId, entry.at) ?? "skip";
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
  const entry = record.entries.find(
    (item) =>
      item.status === "unchecked" &&
      item.transcript !== null &&
      (item.residentAttempts ?? 0) < RESIDENT_ATTEMPTS &&
      (item.residentJudgeCalls ?? 0) < RESIDENT_JUDGE_CALLS &&
      readings.get(item.provider)?.turnMessages !== undefined,
  );
  if (entry === undefined) return { status: "idle" };
  const reading = readings.get(entry.provider)!;
  const transcript = await readTurnTranscript(
    entry.transcript!.path,
    entry.transcript!.start,
    entry.transcript!.end,
  );
  const repositoryRules = await (options.rules ?? recordedRules)(root, entry).catch(() => null);
  let openWork: OwnerRuleTurnEvidence["openWork"] | "skip" | null;
  try {
    openWork = promiseWork(
      entry,
      options.openWork ??
        ((agentId, endedAt) => agentOpenWorkRecords(context.storage, agentId, endedAt)),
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
  let judged = false;
  const ask: OwnerRuleTurnAsk = async (call) => {
    if (deferred) return { status: "failed", reason: "call_failed" };
    const answer = await residentAsk(entry, call);
    if (answer.status === "answered") {
      if (call.stage === "judge") judged = true;
      return answer;
    }
    if (answer.status === "deferred") deferred = true;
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
  const judgeCalls = (entry.residentJudgeCalls ?? 0) + (judged ? 1 : 0);
  if (deferred) {
    // The judgment ran and its checks were held back: count the call, so it is not repeated
    // without bound.
    if (judged)
      await write({ ...entry, updatedAt: finished.toISOString(), residentJudgeCalls: judgeCalls });
    return { status: "deferred", turnKey: entry.turnKey };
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
          residentAttempts: (entry.residentAttempts ?? 0) + 1,
          residentJudgeCalls: judgeCalls,
        };
  const written = await write(attempted);
  return written.length === 1 && settled.status === "judged"
    ? { status: "judged", turnKey: entry.turnKey }
    : { status: "deferred", turnKey: entry.turnKey };
}
