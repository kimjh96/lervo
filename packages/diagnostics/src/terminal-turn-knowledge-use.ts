// ADR-0898: which rules a turn was shown and which its agent said it applied, each with its source,
// or unknown with why. Nothing here reads a delivery as injected, or an injection as used.
import type { EventEnvelope, TerminalTurnKnowledgeUse } from "@lervo/schemas";

/** Where one turn's rule records are in the knowledge store. */
export interface TerminalRuleUseWindow {
  contextEventId: string;
  sessionDigest: string;
  afterSeq: number;
  from: string;
  /** When the turn's first `Stop` was recorded; a held turn goes on after it. Null without one. */
  stoppedAt: string | null;
  /** The session's next prompt, not itself in the turn; null when none followed. */
  before: string | null;
}

/** What the knowledge store recorded of one turn's rules. */
export interface TerminalRuleUseRecords {
  deliveredRuleIds: string[];
  observedRuleIds: string[];
  appliedRuleIds: string[];
  unsettledDeliveries: number;
  unobservableDeliveries: number;
}

/** Reads the records of `windows` by context event ID, or null when the store does not read. */
export type TerminalRuleUseReader = (
  windows: readonly TerminalRuleUseWindow[],
) => ReadonlyMap<string, TerminalRuleUseRecords> | null;

type RulesUse = TerminalTurnKnowledgeUse["rules"];
type UnknownReason = Extract<RulesUse["injected"], { status: "unknown" }>["reason"];

/** The turn's window in the knowledge store, or why the event store cannot name one. */
function turnWindow(
  context: EventEnvelope,
  events: readonly EventEnvelope[],
): TerminalRuleUseWindow | UnknownReason {
  const turns = events.filter(
    (event) =>
      event.type === "terminal.turn.observed" && event.payload.contextEventId === context.eventId,
  );
  if (turns.length === 0) return "turn_not_observed";
  const links = turns.flatMap((turn) => {
    const link = turn.payload.knowledgeLink as
      { sessionDigest: string; startSeq: number | null } | undefined;
    return link === undefined ? [] : [link];
  });
  if (links.length === 0) return "no_knowledge_link";
  // What a held turn received and named after its Stop is still its own, and no later Stop is
  // recorded then, so the turn runs to its session's next prompt.
  const next = events.find(
    (event) =>
      event.type === "terminal.context.prepared" &&
      event.seq > context.seq &&
      event.payload.providerSessionDigest === context.payload.providerSessionDigest,
  );
  const stop = turns.find((turn) => (turn.payload.ending ?? "stop_hook") === "stop_hook");
  // A cached-base prompt ended this turn and prepared no context, so its record is the bound.
  const cachedPrompt = turns.find(
    (turn) => turn.payload.repositoryUnobservedReason === "cached_base_boundary",
  );
  // A second Stop of one turn finds its marker closed, so only the first knows where it began.
  for (const { sessionDigest, startSeq } of links)
    if (startSeq !== null)
      return {
        contextEventId: context.eventId,
        sessionDigest,
        afterSeq: startSeq,
        from: context.occurredAt,
        stoppedAt: stop?.occurredAt ?? null,
        before: (cachedPrompt ?? next)?.occurredAt ?? null,
      };
  return "turn_start_unknown";
}

const unknownRules = (reason: UnknownReason): RulesUse => ({
  injected: { status: "unknown", reason },
  used: { status: "unknown", reason },
});

function rulesUse(records: TerminalRuleUseRecords): RulesUse {
  const observed = new Set(records.observedRuleIds);
  const unobservedRuleIds = records.deliveredRuleIds.filter((id) => !observed.has(id));
  const injected: RulesUse["injected"] =
    observed.size > 0
      ? {
          status: "observed",
          evidence: "provider_transcript_match",
          ruleIds: records.observedRuleIds,
          unobservedRuleIds,
        }
      : records.deliveredRuleIds.length === 0
        ? { status: "unknown", reason: "no_rule_delivery" }
        : {
            status: "unknown",
            reason:
              records.unsettledDeliveries > 0
                ? "not_observed_yet"
                : records.unobservableDeliveries > 0
                  ? "delivery_not_observable"
                  : "transcript_unmatched",
            unobservedRuleIds,
          };
  return {
    injected,
    used:
      records.appliedRuleIds.length > 0
        ? {
            status: "stated",
            evidence: "agent_acknowledgement",
            ruleIds: records.appliedRuleIds,
          }
        : { status: "unknown", reason: "no_acknowledgement" },
  };
}

/** Every context's knowledge use, by context event ID. */
export function terminalTurnKnowledgeUse(
  contexts: readonly EventEnvelope[],
  events: readonly EventEnvelope[],
  read: TerminalRuleUseReader,
): ReadonlyMap<string, TerminalTurnKnowledgeUse> {
  const windows = contexts.map((context) => turnWindow(context, events));
  const readable = windows.filter((window) => typeof window !== "string");
  const records = readable.length === 0 ? new Map<string, never>() : read(readable);
  return new Map(
    contexts.map((context, index) => {
      const window = windows[index]!;
      const found = records?.get(context.eventId);
      const rules =
        typeof window === "string"
          ? unknownRules(window)
          : found === undefined
            ? unknownRules("knowledge_store_unreadable")
            : rulesUse(found);
      return [
        context.eventId,
        {
          rules,
          // Direct provider work returns no receipt for a document, and no signal of its use.
          documents: {
            injected: { status: "unknown", reason: "unmanaged_no_adapter_receipt" },
            used: { status: "unknown", reason: "internal_use_unsupported" },
          },
        },
      ];
    }),
  );
}
