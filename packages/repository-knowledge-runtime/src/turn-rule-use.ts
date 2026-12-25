// ADR-0898: what the knowledge store recorded of the rules each observed turn received and named:
// the deliveries its hooks answered with, what the observer then found of them in the provider's
// transcript, and what the agent said it applied. It decides no state; the coverage report does.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";

const PAGE = 1000;
const DELIVERY = "knowledge.delivery.recorded";
const OBSERVED = "knowledge.delivery.observed";
const ACKNOWLEDGED = "knowledge.delivery.acknowledged";
/** Rules a launch put in the system prompt: before any turn, and in no transcript (ADR-0728). */
const LAUNCH = "launch";
const SESSION_START = "session_start";

/** Where one turn's records are: its session's, from its prompt up to the session's next one. */
export interface TurnRuleUseWindow {
  contextEventId: string;
  sessionDigest: string;
  /** The store's newest sequence at the turn's prompt. */
  afterSeq: number;
  from: string;
  /** When the turn's first `Stop` was recorded; a held turn goes on after it. Null without one. */
  stoppedAt: string | null;
  /** The session's next prompt, not itself in the turn; null when none followed. */
  before: string | null;
}

/** One turn's rule records; each list is sorted and names a rule once. */
export interface TurnRuleUse {
  /** Rules a delivery carried in full. A rule sent by title or ID alone is not one of them. */
  deliveredRuleIds: string[];
  /** Rules the observer found in the provider's transcript. */
  observedRuleIds: string[];
  /** Rules the agent said it applied. */
  appliedRuleIds: string[];
  /** Deliveries that carried a rule in full, can be observed, and that no observation settled. */
  unsettledDeliveries: number;
  /** Deliveries that carried a rule in full where no observer can look for it (ADR-0900). */
  unobservableDeliveries: number;
}

type Payload = Record<string, unknown>;

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const ids = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];

/** The rules a delivery carried in full: those it lists as loaded, and those whose form says so. */
function fullRules(payload: Payload): string[] {
  const forms = Array.isArray(payload.ruleForms) ? (payload.ruleForms as (Payload | null)[]) : [];
  return [
    ...ids(payload.loadedRuleIds),
    ...ids(forms.filter((item) => item?.form === "full").map((item) => item?.ruleId)),
  ];
}

/** The rules one hook answer carried, and whether its provider's transcript can show them. */
interface DeliveredAnswer {
  rules: string[];
  observable: boolean;
}

/** Adds a delivery; one hook answer can record several, which share its observation. */
function deliver(
  delivered: Map<string, DeliveredAnswer>,
  key: string,
  { rules, observable }: DeliveredAnswer,
): void {
  delivered.set(key, { rules: [...(delivered.get(key)?.rules ?? []), ...rules], observable });
}

interface TurnRecords {
  window: TurnRuleUseWindow;
  delivered: Map<string, DeliveredAnswer>;
  /** Session starts that may have ended the turn: its own only if the session then worked on. */
  restarts: [key: string, answer: DeliveredAnswer][];
  applied: Set<string>;
}

/**
 * Each window's rule records, by context event ID. One pass reads the store from the earliest
 * window's prompt to its end, since an observation is recorded after the turn it is about.
 */
export function scanTurnRuleUse(
  storage: Pick<KnowledgeStoreStorage, "events">,
  windows: readonly TurnRuleUseWindow[],
  /** Whether a provider's transcript shows what its hooks gave the model. */
  observable: (adapter: string) => boolean,
): Map<string, TurnRuleUse> {
  const turns = windows.map((window): TurnRecords => ({
    window,
    delivered: new Map(),
    restarts: [],
    applied: new Set(),
  }));
  const observed = new Map<string, string[]>();
  let afterSeq = Math.min(...windows.map((window) => window.afterSeq));
  for (let more = windows.length > 0; more;) {
    const page = storage.events.list({
      afterSeq,
      limit: PAGE,
      types: [DELIVERY, OBSERVED, ACKNOWLEDGED],
    });
    for (const event of page) {
      const payload = event.payload as Payload;
      const session = text(payload.sessionDigest);
      if (session === null) continue;
      if (event.type === OBSERVED) {
        const key = `${session}\0${text(payload.turnDigest)}`;
        observed.set(key, [...(observed.get(key) ?? []), ...ids(payload.observedRuleIds)]);
        continue;
      }
      const at = Date.parse(text(payload.occurredAt) ?? "");
      if (payload.trigger === LAUNCH) continue;
      for (const { window, delivered, restarts, applied } of turns) {
        if (window.sessionDigest !== session || event.seq <= window.afterSeq) continue;
        if (!(at >= Date.parse(window.from))) continue;
        if (window.before !== null && at >= Date.parse(window.before)) continue;
        const rules = fullRules(payload);
        const answer = { rules, observable: observable(text(payload.adapter) ?? "") };
        const key = `${session}\0${text(payload.turnDigest)}`;
        const { stoppedAt } = window;
        if (
          payload.trigger === SESSION_START &&
          (stoppedAt === null || at >= Date.parse(stoppedAt))
        ) {
          // A compaction or clear between turns answers the next prompt, not this turn's. Without
          // a `Stop`, any session start may be the one that ended the turn.
          if (rules.length > 0) restarts.push([key, answer]);
          continue;
        }
        for (const [restart, carried] of restarts.splice(0)) deliver(delivered, restart, carried);
        if (event.type === ACKNOWLEDGED) {
          for (const id of ids(payload.appliedRuleIds)) applied.add(id);
          continue;
        }
        if (rules.length > 0) deliver(delivered, key, answer);
      }
    }
    more = page.length === PAGE;
    if (more) afterSeq = page.at(-1)!.seq;
  }
  return new Map(
    turns.map(({ window, delivered, applied }) => {
      const answers = [...delivered.keys()];
      const unobserved = [...delivered].filter(([key]) => !observed.has(key));
      return [
        window.contextEventId,
        {
          deliveredRuleIds: sorted([...delivered.values()].flatMap(({ rules }) => rules)),
          observedRuleIds: sorted(answers.flatMap((key) => observed.get(key) ?? [])),
          appliedRuleIds: sorted(applied),
          unsettledDeliveries: unobserved.filter(([, answer]) => answer.observable).length,
          unobservableDeliveries: unobserved.filter(([, answer]) => !answer.observable).length,
        },
      ];
    }),
  );
}

const sorted = (values: Iterable<string>): string[] => [...new Set(values)].sort();
