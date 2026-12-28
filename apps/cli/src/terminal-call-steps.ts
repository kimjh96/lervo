// The rules and memory each step of one terminal knowledge answer brings, in order and in the room
// the steps before it left (delivery, "What is delivered"; ADR-0823, ADR-0886). It chooses and
// records nothing: the caller records what was chosen once every step has.
import { AGENT_MEMORY_WRITTEN_CHARACTERS } from "@lervo/repository-knowledge";
import type { DeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";

import { answerLength, callSelection, type TerminalCallRoom } from "./terminal-call-selection.js";
import {
  selectionRecord,
  type TerminalDeliveryRecord,
} from "./terminal-knowledge-delivery-record.js";
import type { TerminalKnowledgeSession } from "./terminal-knowledge-session.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import { memoryForTrigger, type SessionMemory } from "./terminal-memory-delivery.js";
import { measured, type MemorySelectionMeter } from "./terminal-memory-meter.js";
import type { ShellWrites, ShellWriteStep } from "./terminal-shell-writes.js";

/** One step's delivery, recorded once every step has chosen (ADR-0726). */
export interface ChosenDelivery {
  call: TerminalKnowledgeCall;
  delivery: Omit<TerminalDeliveryRecord, "session">;
}

interface CallStepsInput {
  room: TerminalCallRoom & { conversationId?: string | null };
  rules: DeliverableKnowledgeRules;
  memory: SessionMemory | null;
  meter: MemorySelectionMeter | undefined;
  versionLine: string;
  shell: Pick<ShellWrites, "steps" | "written" | "writtenMemory">;
  session: TerminalKnowledgeSession;
  /** The answer's texts so far; each step adds its own. */
  texts: string[];
}

/** What one step brings from memory in the room its rules left, or null when it brings none. */
function stepMemory(
  input: CallStepsInput,
  trigger: ShellWriteStep["memory"],
  selection: ReturnType<typeof callSelection>,
  session: TerminalKnowledgeSession,
) {
  const { memory } = input;
  // A deny reason carries rules only; memory rides on the next allowed call.
  if (memory === null || trigger === null || selection.decision === "deny") return null;
  const { room, texts } = input;
  // One look can find many files, whose lessons get more room than one call's (ADR-1074), within
  // what the provider still takes whole.
  const limit =
    trigger.kind === "written"
      ? Math.min(
          AGENT_MEMORY_WRITTEN_CHARACTERS,
          (room.wholeCharacterLimit ?? Infinity) - answerLength(texts),
        )
      : room.characterLimit;
  return measured(input.meter, () =>
    memoryForTrigger(memory, trigger, {
      delivered: session.delivered,
      givenBefore: session.memoryGivenBefore,
      conversationId: room.conversationId ?? null,
      characterLimit: limit - selection.text.length - 2,
    }),
  );
}

/**
 * The room the rules for files already written have, or null when the answer has none left: they
 * hold nothing and can wait, so they leave the provider's answer one call's room to spare.
 */
function writtenRoom(input: CallStepsInput): TerminalCallRoom | null {
  const { room, texts } = input;
  if (answerLength(texts) > room.characterLimit) return null;
  if (room.wholeCharacterLimit === undefined) return room;
  return { ...room, wholeCharacterLimit: room.wholeCharacterLimit - room.characterLimit };
}

export function answerCallSteps(input: CallStepsInput): {
  session: TerminalKnowledgeSession;
  denied: boolean;
  chosen: ChosenDelivery[];
  /** Whether every rule for the files earlier commands wrote is given. */
  writtenRulesGiven: boolean;
} {
  const { room, rules, memory, versionLine, texts } = input;
  let session = input.session;
  let denied = false;
  const chosen: ChosenDelivery[] = [];
  const answer = (step: ShellWriteStep, stepRoom: TerminalCallRoom) => {
    const selection = callSelection(stepRoom, rules, step.rules, versionLine, session, texts);
    session = { ...session, ...selection.session };
    const remembered = stepMemory(input, step.memory, selection, session);
    if (remembered !== null)
      session = { ...session, delivered: { ...session.delivered, ...remembered.deliveredText } };
    const memoryText = remembered?.text ?? "";
    if (selection.decision === "none" && memoryText === "") return selection;
    denied ||= selection.decision === "deny";
    // One version line per answer, however many calls it covers.
    const ruleText =
      selection.decision === "none"
        ? ""
        : texts.length === 0
          ? selection.text
          : selection.text.slice(versionLine.length).trim();
    texts.push([ruleText, memoryText].filter((text) => text !== "").join("\n\n"));
    const delivery = selectionRecord(step.call, selection, remembered, memory, memoryText);
    if (delivery !== null) chosen.push({ call: step.call, delivery });
    return selection;
  };
  const { written, writtenMemory } = input.shell;
  const writtenStep = (stepRoom: TerminalCallRoom) => {
    const call: TerminalKnowledgeCall = { kind: "write", paths: written!.paths };
    const selection = answer({ call, rules: written!, memory: writtenMemory }, stepRoom);
    return selection.omittedRules.length === 0 && selection.deferredRuleIds.length === 0;
  };
  // What the call may commit comes first, in the room of a call held for its own rules.
  const heldGiven = written?.held === true ? writtenStep(room) : null;
  for (const step of input.shell.steps) {
    // ADR-0823: a denial that fills the answer leaves later calls no room; the repeated call
    // selects for them, so nothing the provider cuts is counted as delivered.
    if (denied && room.wholeCharacterLimit !== undefined) break;
    answer(step, room);
  }
  if (heldGiven !== null) return { session, denied, chosen, writtenRulesGiven: heldGiven };
  const left = written === null || denied ? null : writtenRoom(input);
  if (written === null || left === null)
    return { session, denied, chosen, writtenRulesGiven: false };
  const writtenRulesGiven = writtenStep(left);
  return { session, denied, chosen, writtenRulesGiven };
}
