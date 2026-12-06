// ADR-0738, "A session with no next turn": the knowledge resident judges a turn its `Stop` left
// `unchecked`, only while no turn runs, under the idle two-call limit of ADR-0675 and never
// through the foreground share. One turn per cycle, oldest first; a call that is deferred leaves
// it unchecked for a later cycle or the session's next `Stop`, and a turn a `Stop` judged
// meanwhile is never overwritten.
import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { codexKnowledge } from "@lervo/adapter-codex/knowledge";
import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import { openReadOnlyKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  knowledgeRuleBlock,
  knowledgeRuleRepositoryWide,
  sha256,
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
  readTurnJudgments,
  writeTurnJudgments,
  type TurnJudgmentEntry,
} from "./owner-rule-turn-judgments.js";

export const OWNER_RULE_TURN_JUDGMENT_STAGE = "owner_rule_turn_judgment";
/** Judgments the resident attempts on one turn; one that keeps failing waits for its Stop. */
const RESIDENT_ATTEMPTS = 2;

const readings: ReadonlyMap<string, KnowledgeDeliveryReading> = new Map([
  ["claude", claudeKnowledge],
  ["codex", codexKnowledge],
]);

export type OwnerRuleTurnRejudgeResult =
  | { status: "idle" | "yielded" | "unavailable" }
  | { status: "judged" | "deferred"; turnKey: string };

/** One resident call's answer: `deferred` when the host held it back, `attempted` when it ran. */
export type OwnerRuleTurnResidentAnswer =
  { status: "answered"; value: unknown } | { status: "failed" } | { status: "deferred" };

export type OwnerRuleTurnResidentAsk = (
  entry: TurnJudgmentEntry,
  call: Parameters<OwnerRuleTurnAsk>[0],
) => Promise<OwnerRuleTurnResidentAnswer>;

/** The resident's call: idle-only, governed by the delegation, the host admission, and the budget. */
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
        idleOnly: true,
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

export async function runOwnerRuleTurnRejudgeCycle(
  context: InstructionCaptureContext,
  /** Test seams: the provider call and the rules a turn is judged against. */
  options: {
    ask?: OwnerRuleTurnResidentAsk;
    rules?: typeof recordedRules;
  } = {},
): Promise<OwnerRuleTurnRejudgeResult> {
  if (await context.liveWorkPending()) return { status: "yielded" };
  const root = context.storage.paths.repositoryRoot;
  const now = context.now();
  const entry = (await readTurnJudgments(root, now)).find(
    (item) =>
      item.status === "unchecked" &&
      item.transcript !== null &&
      (item.residentAttempts ?? 0) < RESIDENT_ATTEMPTS &&
      readings.get(item.provider)?.turnMessages !== undefined,
  );
  if (entry === undefined) return { status: "idle" };
  const reading = readings.get(entry.provider)!;
  const transcript = await readTurnTranscript(
    entry.transcript!.path,
    entry.transcript!.start,
    entry.transcript!.end,
  );
  const rules = await (options.rules ?? recordedRules)(root, entry).catch(() => null);
  if (transcript === null || rules === null) return { status: "unavailable" };
  const residentAsk = options.ask ?? governedAsk(context);
  let deferred = false;
  let answered = 0;
  const ask: OwnerRuleTurnAsk = async (call) => {
    if (deferred) return { status: "failed", reason: "call_failed" };
    const answer = await residentAsk(entry, call);
    if (answer.status === "answered") {
      answered += 1;
      return answer;
    }
    if (answer.status === "deferred") deferred = true;
    return { status: "failed", reason: "call_failed" };
  };
  // One call at a time: the host admits one call per repository, so parallel checks would be
  // held back and the turn never finished.
  const judgment = await judgeOwnerRuleTurn({
    rules,
    evidence: turnJudgmentEvidence({
      reading,
      transcript,
      lastMessage: null,
      executionRoot: root,
      openWork: [],
    }),
    ask,
    checks: "sequential",
  });
  const finished = context.now();
  const unchanged = (latest: TurnJudgmentEntry | undefined) => latest?.status === "unchecked";
  // A call the host held back before any call ran is no attempt: the turn waits as it was. One
  // held back after a call ran, or a judgment that did not finish, spends one of its attempts.
  if (deferred && answered === 0) return { status: "deferred", turnKey: entry.turnKey };
  const settled = judgedTurnEntry(
    entry,
    rules,
    {
      judgment: deferred ? { status: "unchecked", reason: "call_failed" } : judgment,
      end: transcript.end,
      basis: "turn",
    },
    { provider: context.provider, model: null },
    finished,
  );
  const attempted =
    settled.status === "judged"
      ? settled
      : { ...settled, residentAttempts: (entry.residentAttempts ?? 0) + 1 };
  await writeTurnJudgments(root, [attempted], {
    now: finished,
    waitMs: 2_000,
    replaces: unchanged,
  });
  return settled.status === "judged"
    ? { status: "judged", turnKey: entry.turnKey }
    : { status: "deferred", turnKey: entry.turnKey };
}
