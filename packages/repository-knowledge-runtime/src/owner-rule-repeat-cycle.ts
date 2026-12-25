// ADR-0744, the third step: what the knowledge store records once an agent breaks one owner rule in
// a third turn within a day, and the rule lifecycle's bound on what that record raises. Each of the
// turns becomes a `knowledge.rule.violation_observed`, a `normal` rule rises to `required` on three
// of them, and a rule Lervo raised returns to `normal` after 30 days without one. A rule the owner
// has ended gains neither: its turns are no evidence for a weight that nothing reads (ADR-0955).
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  KNOWLEDGE_RULE_VIOLATION_WINDOW_MS,
  knowledgeAuthority,
  knowledgeRuleInForce,
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";

import { changeKnowledgeRule, readKnowledgeRuleProfile } from "./knowledge-rule-changes.js";
import { recordKnowledgeRuleViolation } from "./knowledge-rule-violations.js";
import { readKnowledgeStore } from "./knowledge-store.js";
import { withKnowledgeStoreAt } from "./knowledge-write-route.js";
import { ownerRuleRepeats, type OwnerRuleRepeat } from "./owner-rule-repeats.js";
import { readTurnJudgmentRecord } from "./owner-rule-turn-judgments.js";

const PAGE = 500;

export type OwnerRuleRepeatCycleResult =
  | {
      status: "settled";
      /** Violation events this cycle recorded or found already recorded. */
      observed: number;
      raised: string[];
      returned: string[];
      /** Rules at the third step that stay below `required`, with why; never silently. */
      notRaised: { ruleId: string; reason: string }[];
      /** Raised rules 30 days quiet whose return to `normal` was refused, with why. */
      notReturned: { ruleId: string; reason: string }[];
    }
  /** The repository still holds its owner rules, so their lifecycle is not in the store. */
  | { status: "repository_authority" }
  /** The turn-judgment record exists but could not be read, so nothing was counted or written. */
  | { status: "judgments_unreadable" };

/** The events of one type the store holds, oldest first. */
function storeEvents(storage: KnowledgeStoreStorage, type: string) {
  const events: { eventId: string; payload: Record<string, unknown> }[] = [];
  for (let afterSeq = 0; ;) {
    const page = storage.events.list({ afterSeq, limit: PAGE, types: [type] });
    for (const event of page)
      events.push({ eventId: event.eventId, payload: event.payload as Record<string, unknown> });
    if (page.length < PAGE) return events;
    afterSeq = page.at(-1)!.seq;
  }
}

/** Why a store write was refused, as its error code or message says it. */
function refusalOf(error: unknown): string {
  if (error instanceof Error) return (error as Error & { code?: string }).code ?? error.message;
  return String(error);
}

/** Records each third-step turn and raises each `normal` rule they name. */
async function raiseRepeated(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  repeats: readonly OwnerRuleRepeat[],
  now: Date,
) {
  const byRule = new Map<string, string[]>();
  const ended = new Set<string>();
  const notRaised: { ruleId: string; reason: string }[] = [];
  for (const repeat of repeats) {
    // A Lervo requirement judged with the rules, such as a turn's promise, is not an owner rule.
    if (ledger.items.get(repeat.ruleId)?.kind !== "owner_rule") {
      if (!notRaised.some((rule) => rule.ruleId === repeat.ruleId))
        notRaised.push({ ruleId: repeat.ruleId, reason: "not_an_owner_rule" });
      continue;
    }
    if (ended.has(repeat.ruleId)) continue;
    if (!byRule.has(repeat.ruleId)) {
      const { state } = await readKnowledgeRuleProfile(storage, ledger, repeat.ruleId);
      if (!knowledgeRuleInForce(state)) {
        ended.add(repeat.ruleId);
        notRaised.push({ ruleId: repeat.ruleId, reason: "rule_ended" });
        continue;
      }
    }
    const events = byRule.get(repeat.ruleId) ?? [];
    for (const turn of repeat.turns)
      events.push(
        recordKnowledgeRuleViolation(
          storage,
          { ruleId: repeat.ruleId, source: "check_failed", evidenceRef: turn.evidenceDigest },
          new Date(turn.at),
        ),
      );
    byRule.set(repeat.ruleId, events);
  }
  const raised: string[] = [];
  for (const [ruleId, events] of byRule) {
    const profile = await readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), ruleId);
    if (profile.weight === "required") continue;
    if (profile.weight !== "normal") {
      notRaised.push({ ruleId, reason: `weight_${profile.weight}` });
      continue;
    }
    try {
      await changeKnowledgeRule(storage, {
        ruleId,
        request: {
          kind: "weight",
          toWeight: "required",
          reason: "violations",
          by: "lervo",
          evidenceRefs: events,
        },
        now,
      });
      raised.push(ruleId);
    } catch (error) {
      notRaised.push({ ruleId, reason: refusalOf(error) });
    }
  }
  return { observed: [...byRule.values()].flat().length, raised, notRaised };
}

/**
 * Returns each rule Lervo raised on violations to `normal` once the store holds no violation of it
 * from the last 30 days. The raise's own event is the evidence the return names.
 */
async function returnQuiet(storage: KnowledgeStoreStorage, now: Date) {
  const raises = new Map<string, string>();
  for (const event of storeEvents(storage, "knowledge.rule.weight_changed"))
    if (
      event.payload.by === "lervo" &&
      event.payload.reason === "violations" &&
      typeof event.payload.ruleId === "string"
    )
      raises.set(event.payload.ruleId, event.eventId);
  const returned: string[] = [];
  const notReturned: { ruleId: string; reason: string }[] = [];
  if (raises.size === 0) return { returned, notReturned };
  const newest = new Map<string, number>();
  for (const event of storeEvents(storage, "knowledge.rule.violation_observed")) {
    const ruleId = String(event.payload.ruleId);
    const at = Date.parse(String(event.payload.occurredAt));
    if (Number.isFinite(at) && at > (newest.get(ruleId) ?? -Infinity)) newest.set(ruleId, at);
  }
  for (const [ruleId, raiseEvent] of raises) {
    if (now.getTime() - (newest.get(ruleId) ?? -Infinity) <= KNOWLEDGE_RULE_VIOLATION_WINDOW_MS)
      continue;
    const ledger = readKnowledgeStore(storage);
    if (ledger.items.get(ruleId)?.kind !== "owner_rule") continue;
    const profile = await readKnowledgeRuleProfile(storage, ledger, ruleId);
    if (profile.weight !== "required" || !profile.raisedByLervo) continue;
    try {
      await changeKnowledgeRule(storage, {
        ruleId,
        request: {
          kind: "weight",
          toWeight: "normal",
          reason: "violations_stopped",
          by: "lervo",
          evidenceRefs: [raiseEvent],
        },
        now,
      });
      returned.push(ruleId);
    } catch (error) {
      notReturned.push({ ruleId, reason: refusalOf(error) });
    }
  }
  return { returned, notReturned };
}

/**
 * One resident cycle of the third step, with no provider call. Only the host that applies owner
 * rules runs it, since it writes the rules' profiles. A repeat stays visible as
 * `owner_rule_repeated` whatever this cycle could write.
 */
export async function runOwnerRuleRepeatCycle(input: {
  root: string;
  now: Date;
}): Promise<OwnerRuleRepeatCycleResult> {
  const record = await readTurnJudgmentRecord(input.root, input.now);
  // An unread record may hold a third repeat, so returning a quiet rule would pass over it.
  if (record.status === "unreadable") return { status: "judgments_unreadable" };
  const third = ownerRuleRepeats(record.entries, input.now).filter((repeat) => repeat.step === 3);
  return withKnowledgeStoreAt(input.root, async (storage) => {
    const ledger = readKnowledgeStore(storage);
    if (knowledgeAuthority(ledger, storage.manifest.projectId) !== "store")
      return { status: "repository_authority" };
    const { observed, raised, notRaised } = await raiseRepeated(storage, ledger, third, input.now);
    const { returned, notReturned } = await returnQuiet(storage, input.now);
    return { status: "settled", observed, raised, returned, notRaised, notReturned };
  });
}
