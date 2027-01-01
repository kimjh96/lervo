// What a tool call's answer carries in the room its own rules, lessons, and notices leave: the
// documents that name the call's files (ADR-1022), then the rules reads had no room for (ADR-1196).
// Neither holds a call. A call held for its rules carries the second only: its repeat names the
// documents, but comes after what the call does.
import {
  withProcessCostScope as step,
  type KnowledgeDeliveryTrigger,
} from "@lervo/repository-knowledge";

import type { TerminalCallRoom } from "./terminal-call-selection.js";
import { governingDocumentsNotice } from "./terminal-governing-documents.js";
import type { TerminalDeliveryRecord } from "./terminal-knowledge-delivery-record.js";
import type { TerminalKnowledgeSession } from "./terminal-knowledge-session.js";
import { leftOutRulesStep } from "./terminal-left-out-rules.js";

export async function answerRemainder(
  input: Omit<Parameters<typeof leftOutRulesStep>[0], "texts" | "characterLimit"> & {
    room: TerminalCallRoom & { evidenceRoot: string; executionRoot: string };
    /** Whether the call is held for the rules the answer gives. */
    held: boolean;
    triggers: readonly KnowledgeDeliveryTrigger[];
    /** The answer's texts before the documents. */
    before: readonly string[];
    /** Notices the answer ends with, whose room is taken. */
    ending: readonly string[];
    record: (delivery: TerminalDeliveryRecord) => Promise<TerminalKnowledgeSession>;
  },
): Promise<{ session: TerminalKnowledgeSession; texts: string[] }> {
  const { room, held, triggers, before } = input;
  const governing = held
    ? null
    : await step("governing_documents", () =>
        governingDocumentsNotice({
          evidenceRoot: room.evidenceRoot,
          executionRoot: room.executionRoot,
          triggers,
          session: input.session,
          characterLimit: room.governingCharacterLimit ?? room.characterLimit,
          before,
        }),
      );
  const session = governing?.session ?? input.session;
  // Only what says something is a text: an answer with nothing to say is no answer.
  const said = (...texts: readonly (string | null | undefined)[]) =>
    texts.filter((text): text is string => text !== undefined && text !== null && text !== "");
  const documents = said(governing?.text);
  // Only an answer that says how much its provider takes whole has room to tell of.
  if (room.wholeCharacterLimit === undefined) return { session, texts: documents };
  // An act that runs is told of itself after this, such as what a push's decisions may contradict,
  // at a length nobody knows here. So it brings none, and the rules wait for the next answer.
  const actRuns = !held && triggers.some(({ kind }) => kind === "action");
  const leftOut = leftOutRulesStep({
    ...input,
    session,
    texts: [...before, ...documents, ...input.ending],
    // What the documents leave free for other lines stays free here too.
    characterLimit: actRuns ? 0 : (room.governingCharacterLimit ?? room.wholeCharacterLimit),
  });
  const { delivery } = leftOut;
  const texts = said(...documents, leftOut.text);
  if (delivery === null) return { session: leftOut.session, texts };
  const recorded = await step("record_left_out", () =>
    input.record({
      session: leftOut.session,
      ...delivery,
      decision: held ? "deny" : delivery.decision,
    }),
  );
  return { session: recorded, texts };
}
