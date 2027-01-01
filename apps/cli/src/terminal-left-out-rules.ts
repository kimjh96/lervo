// Carries the rules a read had no room for into the room later parts and later answers leave
// (delivery, "What a read left out"; ADR-1196). Before, such a rule came again only with a call its
// scope matched, so a file changed by a program could be committed without it.
import { deliverLeftOutRules } from "@lervo/repository-knowledge";
import type { DeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";

import { answerLength } from "./terminal-call-selection.js";
import type { ChosenDelivery } from "./terminal-call-steps.js";
import {
  DELIVERY_UNRECORDED_NOTICE,
  type TerminalDeliveryRecord,
} from "./terminal-knowledge-delivery-record.js";
import type { TerminalKnowledgeSession } from "./terminal-knowledge-session.js";
import { MAXIMUM_RULES_LEFT_OUT } from "./terminal-knowledge-session-state.js";

const SEPARATOR = "\n\n";

/** The rules the session waits for once this answer's reads named theirs, the oldest first. */
function waitingRules(
  session: TerminalKnowledgeSession,
  chosen: readonly ChosenDelivery[],
): string[] {
  const named = chosen.flatMap(({ call, delivery }) =>
    call.kind === "read" ? delivery.omittedRules.map(({ itemId }) => itemId) : [],
  );
  return [...new Set([...(session.rulesLeftOut ?? []), ...named])].slice(-MAXIMUM_RULES_LEFT_OUT);
}

function withWaiting(
  { rulesLeftOut: _before, ...session }: TerminalKnowledgeSession,
  leftOut: string[],
): TerminalKnowledgeSession {
  return leftOut.length === 0 ? session : { ...session, rulesLeftOut: leftOut };
}

/**
 * What the rest of an answer carries of the rules reads left out, and the session after it. It
 * takes only what `texts`, the whole answer so far, leaves of `characterLimit`, so the call's own
 * rules, lessons, and documents lose no room to it.
 */
export function leftOutRulesStep(input: {
  rules: DeliverableKnowledgeRules;
  session: TerminalKnowledgeSession;
  chosen: readonly ChosenDelivery[];
  versionLine: string;
  texts: readonly string[];
  characterLimit: number;
}): {
  session: TerminalKnowledgeSession;
  text: string;
  delivery: Omit<TerminalDeliveryRecord, "session"> | null;
} {
  const { session, texts, versionLine } = input;
  const waiting = waitingRules(session, input.chosen);
  if (waiting.length === 0) return { session, text: "", delivery: null };
  // An answer that names rules says which version they are of, once.
  const lead = texts.some((text) => text.startsWith(versionLine)) ? "" : versionLine + SEPARATOR;
  const given = deliverLeftOutRules({
    rules: input.rules.rules,
    leftOut: waiting,
    delivered: session.delivered,
    // Its own record may be refused, and the answer then says so after it.
    room:
      input.characterLimit -
      answerLength(texts) -
      lead.length -
      DELIVERY_UNRECORDED_NOTICE.length -
      2 * SEPARATOR.length,
  });
  const after = withWaiting(session, given.leftOut);
  if (given.text === "") return { session: after, text: "", delivery: null };
  const text = lead + given.text;
  return {
    session: { ...after, delivered: { ...after.delivered, ...given.delivered } },
    text,
    delivery: {
      trigger: "tool_call",
      decision: "context",
      selectedRuleIds: [...given.loadedRuleIds, ...given.titleRuleIds],
      loadedRuleIds: given.loadedRuleIds,
      omittedRules: [],
      ruleForms: [
        ...given.loadedRuleIds.map((ruleId) => ({ ruleId, form: "full" as const })),
        ...given.titleRuleIds.map((ruleId) => ({ ruleId, form: "title" as const })),
      ],
      outputCharacters: text.length,
    },
  };
}
