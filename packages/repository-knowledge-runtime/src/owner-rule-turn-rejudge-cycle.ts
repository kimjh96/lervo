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
import { judgeOwnerRuleTurn, type OwnerRuleTurnAsk } from "./owner-rule-turn-judge.js";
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

/** The resident's call: idle-only, governed by the delegation, the host admission, and the budget. */
function idleAsk(
  context: InstructionCaptureContext,
  entry: TurnJudgmentEntry,
): {
  ask: OwnerRuleTurnAsk;
  deferred: () => boolean;
} {
  let deferred = false;
  return {
    deferred: () => deferred,
    ask: async ({ stage, systemPrompt, request }) => {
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
      if (call.status === "deferred") deferred = true;
      return { status: "failed", reason: "call_failed" };
    },
  };
}

/** The rules a turn is judged against again: those it recorded, or every rule for every action. */
async function rulesFor(repositoryRoot: string, entry: TurnJudgmentEntry) {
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
  const rules = await rulesFor(root, entry).catch(() => null);
  if (transcript === null || rules === null) return { status: "unavailable" };
  const { ask, deferred } = idleAsk(context, entry);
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
  });
  const finished = context.now();
  const unchanged = (latest: TurnJudgmentEntry | undefined) => latest?.status === "unchecked";
  // A call the host held back is not a failure of the turn's judgment: it stays as it was.
  if (deferred()) return { status: "deferred", turnKey: entry.turnKey };
  if (judgment.status !== "judged") {
    await writeTurnJudgments(
      root,
      [
        {
          ...entry,
          updatedAt: finished.toISOString(),
          reason: judgment.reason,
          residentAttempts: (entry.residentAttempts ?? 0) + 1,
        },
      ],
      { now: finished, waitMs: 2_000, replaces: unchanged },
    );
    return { status: "deferred", turnKey: entry.turnKey };
  }
  const hashes = new Map(rules.map((rule) => [rule.ruleId, rule.contentHash]));
  const { reason: _reason, ...judged } = entry;
  await writeTurnJudgments(
    root,
    [
      {
        ...judged,
        updatedAt: finished.toISOString(),
        judge: { provider: context.provider, model: null },
        basis: "turn",
        status: "judged",
        rules: judgment.rules.map(({ ruleId, result }) => ({
          ruleId,
          contentHash: hashes.get(ruleId) ?? "",
          result,
        })),
        violations: judgment.violations,
      },
    ],
    {
      now: finished,
      waitMs: 2_000,
      replaces: unchanged,
    },
  );
  return { status: "judged", turnKey: entry.turnKey };
}
