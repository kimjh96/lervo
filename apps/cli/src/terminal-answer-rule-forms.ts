// The form each rule of one tool call's answer arrived in, and what the call does (ADR-0853). The
// rules for every reply end the answer after the call's own rules, so the first delivery recorded
// for the answer lists them too. An answer that carries nothing but them is recorded only when
// their forms differ from what this session was last recorded to have, since almost every tool
// call has one and the record would only repeat the last.
import { sha256 } from "@lervo/repository-knowledge";
import type { KnowledgeCallKind } from "@lervo/schemas";

import type { LoadedEveryReplyEnding } from "./terminal-every-reply-rules.js";
import type { TerminalDeliveryRecord } from "./terminal-knowledge-delivery-record.js";
import type { TerminalKnowledgeSession } from "./terminal-knowledge-session.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";

/** What the tool hook knows of the answer its delivery becomes. */
export interface TerminalToolAnswer {
  /** The rules for every reply that end the answer, or null when it has none. */
  ending: LoadedEveryReplyEnding | null;
  /** Whether the provider's reading could tell what the call does. */
  classified: boolean;
}

type RecordDelivery = (delivery: TerminalDeliveryRecord) => Promise<TerminalKnowledgeSession>;

/** What one call does, or null for the start of a session or a prompt, which is no tool call. */
function callKind(call: TerminalKnowledgeCall): KnowledgeCallKind | null {
  switch (call.kind) {
    case "session_start":
    case "prompt":
      return null;
    case "write":
      return call.possible === true ? "possible_write" : "write";
    case "action":
      return call.action;
    case "read":
      return "read";
  }
}

/** Each kind once: a command may have more statements than one record lists. */
function callKinds(calls: readonly TerminalKnowledgeCall[]): KnowledgeCallKind[] {
  return [...new Set(calls.flatMap((call) => callKind(call) ?? []))];
}

/**
 * `record` for the deliveries of one tool call's answer. A delivery made while the call is
 * answered names what the call does and, the first time, the rules that end the answer; the rules
 * an earlier hook or the launch gave keep their own record. `recordEnding` closes the answer.
 */
export function toolAnswerRecorder(
  record: RecordDelivery,
  answer: TerminalToolAnswer | undefined,
  calls: readonly TerminalKnowledgeCall[],
): {
  record: (
    delivery: TerminalDeliveryRecord,
    call?: TerminalKnowledgeCall,
  ) => Promise<TerminalKnowledgeSession>;
  recordEnding: (
    session: TerminalKnowledgeSession,
    decision: "context" | "deny",
  ) => Promise<TerminalKnowledgeSession>;
} {
  if (answer === undefined) return { record, recordEnding: (session) => Promise.resolve(session) };
  const ending = answer.ending;
  const digest = ending === null ? null : sha256(JSON.stringify(ending.ruleForms));
  const kinds = (of: readonly TerminalKnowledgeCall[]): KnowledgeCallKind[] =>
    answer.classified ? callKinds(of) : ["unknown"];
  let recorded = ending === null;
  const withEnding = async (
    delivery: TerminalDeliveryRecord,
    of: readonly TerminalKnowledgeCall[],
  ): Promise<TerminalKnowledgeSession> => {
    const { ruleForms: carried, fullRules: endingRules } =
      recorded || ending === null ? { ruleForms: [], fullRules: [] } : ending;
    const session = recorded
      ? delivery.session
      : { ...delivery.session, everyReplyRecorded: digest! };
    recorded = true;
    return record({
      ...delivery,
      session,
      ruleForms: [...(delivery.ruleForms ?? []), ...carried],
      endingRules,
      callKinds: kinds(of),
    });
  };
  return {
    record: (delivery, call) =>
      delivery.trigger === "tool_call" || delivery.trigger === "gate"
        ? withEnding(delivery, call === undefined ? calls : [call])
        : record(delivery),
    recordEnding: (session, decision) =>
      recorded || session.everyReplyRecorded === digest
        ? Promise.resolve(session)
        : withEnding(
            {
              session,
              trigger: "tool_call",
              decision,
              selectedRuleIds: [],
              loadedRuleIds: [],
              omittedRules: [],
              outputCharacters: ending!.text.length,
            },
            calls,
          ),
  };
}
