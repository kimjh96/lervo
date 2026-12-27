// ADR-0853: reads what the rule report counts of delivery, the `knowledge.delivery.recorded` and
// `knowledge.turn.rules_checked` records of a time window. As with the action checks, a scan starts
// after an event an earlier report saw, so its cost follows the records since then.
import {
  openReadOnlyKnowledgeStoreStorage,
  type KnowledgeStoreStorage,
} from "@lervo/project-storage";
import {
  KNOWLEDGE_CALL_KINDS,
  KNOWLEDGE_RULE_FORMS,
  type KnowledgeCallKind,
  type KnowledgeRuleForm,
} from "@lervo/schemas";

const PAGE = 1000;
const DELIVERY = "knowledge.delivery.recorded";
const TURN = "knowledge.turn.rules_checked";

/** One delivery as the report reads it. */
export interface RuleDelivery {
  at: number;
  sessionDigest: string;
  agentId: string | null;
  /** One answer: every record the same hook answer made has it. */
  turnDigest: string;
  trigger: string;
  decision: string;
  selectedRules: number;
  loadedRuleIds: readonly string[];
  /** Rules it says no longer apply to it: in a `launch`, those the earlier launch alone carried. */
  droppedRuleIds: readonly string[];
  /** Null in a record written without them, whose forms are unknown. */
  ruleForms: readonly { ruleId: string; form: KnowledgeRuleForm }[] | null;
  /** Null in a record written without them, whose calls are unknown. */
  callKinds: readonly KnowledgeCallKind[] | null;
  /** Whose context of the session it went to; `unknown` in a record that does not say (ADR-1021). */
  context: "session" | "subagent" | "unknown";
  /** When the session's context was last emptied; null in a record that does not know it. */
  contextStartedAt: number | null;
}

/** One ended turn's writes and the rules their scopes select, as the report reads it. */
export interface TurnRulesCheck {
  at: number;
  agentId: string | null;
  writtenPaths: number;
  uncheckedWrites: number;
  missingRules: number;
  uncountedRules: number;
}

export interface RuleDeliveryScan {
  deliveries: RuleDelivery[];
  turns: TurnRulesCheck[];
  /** The scan read every record after this sequence number. */
  afterSeq: number;
  /** The newest record it saw, or null when the store held none. */
  throughSeq: number | null;
}

/** The window a scan reads: records whose time is in `[from, to)`, after `afterSeq`. */
export interface RuleDeliveryWindow {
  from: string;
  to: string;
  afterSeq: number;
}

type Payload = Record<string, unknown>;

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const count = (value: unknown): number => (typeof value === "number" ? value : 0);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const known = <T extends string>(values: readonly T[], value: unknown): value is T =>
  (values as readonly unknown[]).includes(value);

/** The rules a record leaves out as not applying, apart from those it had no room for. */
function droppedRuleIds(value: unknown): string[] {
  return list(value).flatMap((item) => {
    const omitted = item as Payload | null;
    const ruleId = text(omitted?.itemId);
    return ruleId !== null && omitted?.reason === "not_applicable" ? [ruleId] : [];
  });
}

/** The listed forms, or null when the record has none or names one this reader does not know. */
function ruleForms(value: unknown): RuleDelivery["ruleForms"] {
  if (!Array.isArray(value)) return null;
  const forms: { ruleId: string; form: KnowledgeRuleForm }[] = [];
  for (const item of value as (Payload | null)[]) {
    const ruleId = text(item?.ruleId);
    const form = item?.form;
    if (ruleId === null || !known(KNOWLEDGE_RULE_FORMS, form)) return null;
    forms.push({ ruleId, form });
  }
  return forms;
}

/** Only a session's own context has the system prompt a launch carries its rules in. */
function contextOf(payload: Payload): RuleDelivery["context"] {
  if (payload.trigger === "launch" || payload.subagentDigest === null) return "session";
  return text(payload.subagentDigest) === null ? "unknown" : "subagent";
}

function delivery(payload: Payload, at: number): RuleDelivery | null {
  const sessionDigest = text(payload.sessionDigest);
  const turnDigest = text(payload.turnDigest);
  const trigger = text(payload.trigger);
  if (sessionDigest === null || turnDigest === null || trigger === null) return null;
  const kinds = payload.callKinds;
  const contextStartedAt = Date.parse(text(payload.contextStartedAt) ?? "");
  return {
    at,
    sessionDigest,
    agentId: text(payload.agentId),
    turnDigest,
    trigger,
    decision: text(payload.decision) ?? "unknown",
    selectedRules: list(payload.selectedRuleIds).length,
    loadedRuleIds: list(payload.loadedRuleIds).filter((id) => typeof id === "string"),
    droppedRuleIds: droppedRuleIds(payload.omittedRules),
    ruleForms: ruleForms(payload.ruleForms),
    callKinds: Array.isArray(kinds)
      ? kinds.map((kind) => (known(KNOWLEDGE_CALL_KINDS, kind) ? kind : "unknown"))
      : null,
    context: contextOf(payload),
    contextStartedAt: Number.isNaN(contextStartedAt) ? null : contextStartedAt,
  };
}

function turnCheck(payload: Payload, at: number): TurnRulesCheck {
  return {
    at,
    agentId: text(payload.agentId),
    writtenPaths: count(payload.writtenPaths),
    uncheckedWrites: count(payload.uncheckedWrites),
    missingRules: list(payload.missingRules).length,
    uncountedRules: count(payload.uncountedRules),
  };
}

/** The window's delivery and turn records, oldest first; a record that does not read is left out. */
export function scanRuleDeliveries(
  storage: Pick<KnowledgeStoreStorage, "events">,
  window: RuleDeliveryWindow,
): RuleDeliveryScan {
  const from = Date.parse(window.from);
  const to = Date.parse(window.to);
  const deliveries: RuleDelivery[] = [];
  const turns: TurnRulesCheck[] = [];
  let throughSeq: number | null = null;
  for (let afterSeq = window.afterSeq; ;) {
    const page = storage.events.list({ afterSeq, limit: PAGE, types: [DELIVERY, TURN] });
    for (const event of page) {
      throughSeq = event.seq;
      const payload = event.payload as Payload;
      const at = Date.parse(text(payload.occurredAt) ?? "");
      if (!(at >= from && at < to)) continue;
      if (event.type === TURN) turns.push(turnCheck(payload, at));
      else {
        const read = delivery(payload, at);
        if (read !== null) deliveries.push(read);
      }
    }
    if (page.length < PAGE) return { deliveries, turns, afterSeq: window.afterSeq, throughSeq };
    afterSeq = page.at(-1)!.seq;
  }
}

/** The scan over the knowledge store this checkout reads. */
export async function readRuleDeliveries(
  root: string,
  window: RuleDeliveryWindow,
): Promise<RuleDeliveryScan> {
  const storage = await openReadOnlyKnowledgeStoreStorage(root);
  try {
    return scanRuleDeliveries(storage, window);
  } finally {
    await storage.close().catch(() => undefined);
  }
}
