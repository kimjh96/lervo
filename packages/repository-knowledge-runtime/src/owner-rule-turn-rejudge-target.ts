// ADR-0738, "A session with no next turn": which unchecked turn or correction the knowledge
// resident judges next, and what it is judged against. Oldest first, a turn's own judgment before
// its correction, each within its resident attempts and judgment calls; the rules the turn
// recorded, those its hold named, and for promises the agent's records open when it ended
// (ADR-0747, ADR-0764). The cycle that makes the calls and writes the outcome is
// `owner-rule-turn-rejudge-cycle.ts`.
import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { codexKnowledge } from "@lervo/adapter-codex/knowledge";
import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import { openReadOnlyKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeRuleBlock,
  knowledgeRuleRepositoryWide,
  TURN_PROMISE_REQUIREMENT_ID,
  type OwnerRuleTurnEvidence,
} from "@lervo/repository-knowledge";

import { readDeliverableKnowledgeRules } from "./knowledge-store-reads.js";
import { correctionToJudge, heldRuleIds, namedCorrections } from "./owner-rule-turn-correction.js";
import type { TurnJudgmentEntry } from "./owner-rule-turn-judgments.js";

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

export const turnReadings: ReadonlyMap<string, KnowledgeDeliveryReading> = new Map([
  ["claude", claudeKnowledge],
  ["codex", codexKnowledge],
]);

type DeliverableRule = Parameters<typeof knowledgeRuleRepositoryWide>[0];

/**
 * The rules a turn is judged against again: those it recorded, or every rule for every action,
 * and `also`, the rules a correction is judged against beside them.
 */
export function rulesJudgedAgain<Rule extends DeliverableRule>(
  rules: readonly Rule[],
  entry: Pick<TurnJudgmentEntry, "rules">,
  also: readonly string[],
): Rule[] {
  const recorded = new Set(entry.rules.map((rule) => rule.ruleId));
  const named = new Set(also);
  return rules.filter(
    (rule) =>
      named.has(rule.ruleId) ||
      (recorded.size === 0 ? knowledgeRuleRepositoryWide(rule) : recorded.has(rule.ruleId)),
  );
}

export async function recordedRules(
  repositoryRoot: string,
  entry: TurnJudgmentEntry,
  also: readonly string[] = [],
) {
  const storage = await openReadOnlyKnowledgeStoreStorage(repositoryRoot);
  try {
    const { rules } = await readDeliverableKnowledgeRules(storage, repositoryRoot);
    return rulesJudgedAgain(rules, entry, also).map((rule) => ({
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
export function promiseWork(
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
export type ResidentTarget = {
  entry: TurnJudgmentEntry;
  range: { path: string; start: number; end: number };
  also: string[];
  endedAt: string;
  attempts: number;
  judgeCalls: number;
} & ({ kind: "turn" } | { kind: "correction"; named: TurnJudgmentEntry[] });

const within = (attempts = 0, calls = 0) =>
  attempts < RESIDENT_ATTEMPTS && calls < RESIDENT_JUDGE_CALLS;

/**
 * Whether no `Stop` that left `reason` could read whose turn `entry` is. The resident reads the
 * agent from the entry alone, so judging it would take an unread agent for none (ADR-0852).
 */
const agentUnread = (entry: TurnJudgmentEntry, reason: TurnJudgmentEntry["reason"]) =>
  entry.agentId === null && reason === "agent_unreadable";

/**
 * An unchecked turn the resident still judges: its provider's words can be read, its entry names
 * the stretch to read and does not leave its agent unread, and it is within its attempts and
 * judgment calls. Otherwise nothing judges it later and it waits only to read as `unjudged`
 * (ADR-0852).
 */
export function turnAwaitsResident(entry: TurnJudgmentEntry): boolean {
  return (
    entry.status === "unchecked" &&
    !agentUnread(entry, entry.reason) &&
    entry.transcript !== null &&
    turnReadings.get(entry.provider)?.turnMessages !== undefined &&
    within(entry.residentAttempts, entry.residentJudgeCalls)
  );
}

/**
 * The oldest turn or correction a cycle can judge, a turn's own judgment before its correction.
 * `skip` names turns a drain already found unreadable, so it reaches them again only in a later
 * cycle, never twice in a row (ADR-0852).
 */
export function residentTarget(
  entries: readonly TurnJudgmentEntry[],
  skip: ReadonlySet<string> = new Set(),
): ResidentTarget | null {
  for (const entry of entries) {
    if (turnReadings.get(entry.provider)?.turnMessages === undefined) continue;
    if (skip.has(entry.turnKey)) continue;
    if (turnAwaitsResident(entry) && entry.transcript !== null)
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
    if (
      correction !== null &&
      !agentUnread(entry, entry.reason) &&
      !agentUnread(entry, correction.reason) &&
      within(correction.residentAttempts, correction.residentJudgeCalls)
    )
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
