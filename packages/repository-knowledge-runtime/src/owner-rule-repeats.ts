// ADR-0744, "Repeats escalate, for every rule": confirmed violations counted per agent and rule
// over a rolling day, at most one per turn. The count's step decides what follows a breach: the
// point's own action at the first, the agent's prompt context at the second, and at the third the
// store's violation events, a `required` raise, and an `owner_rule_repeated` item for the owner.
import { canonicalJson, sha256 } from "@lervo/repository-knowledge";

import type { TurnJudgmentEntry, TurnJudgmentViolation } from "./owner-rule-turn-judgments.js";

/** A transcript range a turn judgment read. */
export type TurnJudgmentTranscript = NonNullable<TurnJudgmentEntry["transcript"]>;

/** How far back a repeat counts. */
export const OWNER_RULE_REPEAT_WINDOW_MS = 24 * 60 * 60 * 1000;

/** The step a count of violating turns reaches; the third and every later one are step 3. */
export type OwnerRuleRepeatStep = 1 | 2 | 3;

/** One turn that broke the rule, with its newest confirmed quote and its evidence digest. */
export interface OwnerRuleRepeatTurn {
  turnKey: string;
  at: string;
  quote: string;
  /**
   * Where the quoted words are: the transcript range the judgment read them from, the turn's own
   * or, for words written after its hold, the holding turn's; null when the record names none.
   */
  transcript: TurnJudgmentTranscript | null;
  /**
   * The digest of the turn and its violation's judgment and check digests. A check's own answer
   * names only its verdict, so its digest is the same for every confirmed violation; the turn key
   * makes each turn's evidence its own.
   */
  evidenceDigest: string;
}

export interface OwnerRuleRepeat {
  agentId: string;
  ruleId: string;
  step: OwnerRuleRepeatStep;
  count: number;
  /** Oldest first. */
  turns: OwnerRuleRepeatTurn[];
}

/** The evidence a turn violation is recorded with in the knowledge store. */
export function turnViolationEvidenceDigest(
  turnKey: string,
  violation: Pick<
    TurnJudgmentViolation,
    "ruleId" | "kind" | "index" | "judgmentDigest" | "checkDigest"
  >,
): string {
  return sha256(
    canonicalJson({
      turnKey,
      ruleId: violation.ruleId,
      kind: violation.kind,
      index: violation.index,
      judgmentDigest: violation.judgmentDigest,
      checkDigest: violation.checkDigest,
    }),
  );
}

export function ownerRuleRepeatStep(count: number): OwnerRuleRepeatStep {
  return count >= 3 ? 3 : count === 2 ? 2 : 1;
}

/**
 * Each agent's repeats of each rule in the day before `now`. A turn counts once per rule, from its
 * own violations and the words it wrote after its hold. An earlier turn's after-hold words belong
 * to the turn that held it, so an entry another turn held adds none. A session no Lervo agent ran
 * has no one to escalate to and is left out.
 */
export function ownerRuleRepeats(
  entries: readonly TurnJudgmentEntry[],
  now: Date,
): OwnerRuleRepeat[] {
  const groups = new Map<
    string,
    { agentId: string; ruleId: string; turns: OwnerRuleRepeatTurn[] }
  >();
  for (const entry of entries) {
    const age = now.getTime() - Date.parse(entry.at);
    if (entry.agentId === null || !(age >= 0 && age <= OWNER_RULE_REPEAT_WINDOW_MS)) continue;
    const afterHold = entry.heldBy === undefined ? entry.afterHold : undefined;
    const found = [
      ...entry.violations.map((violation) => ({ violation, transcript: entry.transcript })),
      ...(afterHold?.violations ?? []).map((violation) => ({
        violation,
        transcript: afterHold?.transcript ?? null,
      })),
    ];
    for (const ruleId of new Set(found.map(({ violation }) => violation.ruleId))) {
      const ofRule = found.filter(({ violation }) => violation.ruleId === ruleId);
      const newest = ofRule.at(-1)!;
      const key = `${entry.agentId}\0${ruleId}`;
      const group = groups.get(key) ?? { agentId: entry.agentId, ruleId, turns: [] };
      group.turns.push({
        turnKey: entry.turnKey,
        at: entry.at,
        quote: newest.violation.quote,
        transcript: newest.transcript,
        evidenceDigest: turnViolationEvidenceDigest(entry.turnKey, ofRule[0]!.violation),
      });
      groups.set(key, group);
    }
  }
  return [...groups.values()]
    .map((group) => {
      const turns = [...group.turns].sort(
        (left, right) => left.at.localeCompare(right.at) || (left.turnKey < right.turnKey ? -1 : 1),
      );
      return { ...group, turns, count: turns.length, step: ownerRuleRepeatStep(turns.length) };
    })
    .sort(
      (left, right) =>
        left.agentId.localeCompare(right.agentId) || left.ruleId.localeCompare(right.ruleId),
    );
}

/** The highest step one agent reached on one rule within a span, and when it first reached it. */
export interface OwnerRuleEscalation {
  agentId: string;
  ruleId: string;
  step: 2 | 3;
  reachedAt: string;
}

/**
 * Each agent's highest step of each rule at the turns from `from` up to `to`, read as the day
 * before each turn stood then. Turns before `from` count toward a step only.
 */
export function ownerRuleEscalations(
  entries: readonly TurnJudgmentEntry[],
  from: number,
  to: number,
): OwnerRuleEscalation[] {
  const reached = new Map<string, OwnerRuleEscalation>();
  const times = [...new Set(entries.map((entry) => entry.at))]
    .filter((at) => Date.parse(at) >= from && Date.parse(at) < to)
    .sort();
  for (const at of times)
    for (const repeat of ownerRuleRepeats(entries, new Date(at))) {
      if (repeat.step === 1 || repeat.turns.at(-1)!.at !== at) continue;
      const key = `${repeat.agentId}\0${repeat.ruleId}`;
      if ((reached.get(key)?.step ?? 1) >= repeat.step) continue;
      reached.set(key, {
        agentId: repeat.agentId,
        ruleId: repeat.ruleId,
        step: repeat.step,
        reachedAt: at,
      });
    }
  return [...reached.values()].sort(
    (left, right) =>
      left.agentId.localeCompare(right.agentId) || left.ruleId.localeCompare(right.ruleId),
  );
}
