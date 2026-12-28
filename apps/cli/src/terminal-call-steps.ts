// The rules and memory each step of one terminal knowledge answer brings, in order and in the room
// the steps before it left (delivery, "What is delivered"; ADR-0823, ADR-0886). It chooses and
// records nothing: the caller records what was chosen once every step has.
import { AGENT_MEMORY_CALL_CHARACTERS } from "@lervo/repository-knowledge";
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

/** One step's part of the answer: its rules, then what it brings from memory. */
interface StepPart {
  step: ShellWriteStep;
  selection: ReturnType<typeof callSelection>;
  ruleText: string;
}

/** What one step brings from memory in the room the answer's rules left, or null for none. */
function stepMemory(
  input: CallStepsInput,
  { step, selection }: StepPart,
  session: TerminalKnowledgeSession,
  /** The length of the answer so far, every step's rules included. */
  said: number,
) {
  const { memory, room } = input;
  const trigger = step.memory;
  if (memory === null || trigger === null) return null;
  // The step's rules come out of the room, and the answer stays within what the provider takes whole.
  const left = (own: number) =>
    Math.min(own - selection.text.length, (room.wholeCharacterLimit ?? Infinity) - said) - 2;
  // Lessons on the very files get more room than one call's rules; one for a folder above them waits
  // when it does not fit beside those. A look at written files stands for every file it found, so
  // both share the larger room (ADR-1074).
  const above = trigger.kind === "written" ? AGENT_MEMORY_CALL_CHARACTERS : room.characterLimit;
  // A session start is no call: its answer also carries other sections, so its room is all it has.
  const most =
    trigger.kind === "session_start" ? room.characterLimit : AGENT_MEMORY_CALL_CHARACTERS;
  return measured(input.meter, () =>
    memoryForTrigger(memory, trigger, {
      delivered: session.delivered,
      givenBefore: session.memoryGivenBefore,
      conversationId: room.conversationId ?? null,
      characterLimit: left(most),
      aboveCharacterLimit: left(above),
    }),
  );
}

/**
 * The room the rules for files already written have, or null when the answer has none left: they
 * hold nothing and can wait, so they leave the provider's answer one call's room to spare.
 */
function writtenRoom(room: TerminalCallRoom, texts: readonly string[]): TerminalCallRoom | null {
  if (answerLength(texts) > room.characterLimit) return null;
  if (room.wholeCharacterLimit === undefined) return room;
  return { ...room, wholeCharacterLimit: room.wholeCharacterLimit - room.characterLimit };
}

/**
 * The rules of every step, in order. The memory waits until they are all chosen, because a later
 * step can still deny the call.
 */
function stepRules(input: CallStepsInput) {
  const { room, rules, versionLine } = input;
  let session = input.session;
  let denied = false;
  const parts: StepPart[] = [];
  const said = () => [...input.texts, ...parts.map(({ ruleText }) => ruleText)];
  const choose = (step: ShellWriteStep, stepRoom: TerminalCallRoom) => {
    const before = said();
    const selection = callSelection(stepRoom, rules, step.rules, versionLine, session, before);
    session = { ...session, ...selection.session };
    denied ||= selection.decision === "deny";
    // One version line per answer, however many calls it covers.
    const ruleText =
      selection.decision === "none"
        ? ""
        : answerLength(before) === 0
          ? selection.text
          : selection.text.slice(versionLine.length).trim();
    parts.push({ step, selection, ruleText });
    return selection;
  };
  const { written, writtenMemory } = input.shell;
  const writtenStep = (stepRoom: TerminalCallRoom) => {
    const call: TerminalKnowledgeCall = { kind: "write", paths: written!.paths };
    const selection = choose({ call, rules: written!, memory: writtenMemory }, stepRoom);
    return selection.omittedRules.length === 0 && selection.deferredRuleIds.length === 0;
  };
  // What the call may commit comes first, in the room of a call held for its own rules.
  const heldGiven = written?.held === true ? writtenStep(room) : null;
  for (const step of input.shell.steps) {
    // ADR-0823: a denial that fills the answer leaves later calls no room; the repeated call
    // selects for them, so nothing the provider cuts is counted as delivered.
    if (denied && room.wholeCharacterLimit !== undefined) break;
    choose(step, room);
  }
  let writtenRulesGiven = heldGiven ?? false;
  if (written !== null && heldGiven === null && !denied) {
    const left = writtenRoom(room, said());
    if (left !== null) writtenRulesGiven = writtenStep(left);
  }
  return { session, denied, parts, writtenRulesGiven };
}

export function answerCallSteps(input: CallStepsInput): {
  session: TerminalKnowledgeSession;
  denied: boolean;
  chosen: ChosenDelivery[];
  /** Whether every rule for the files earlier commands wrote is given. */
  writtenRulesGiven: boolean;
} {
  const { memory, texts } = input;
  const { denied, parts, writtenRulesGiven, ...ruled } = stepRules(input);
  let { session } = ruled;
  const chosen: ChosenDelivery[] = [];
  const answer = [...texts, ...parts.map(({ ruleText }) => ruleText)];
  for (const [index, part] of parts.entries()) {
    // A deny reason carries rules only; memory rides on the next allowed call.
    const remembered = denied ? null : stepMemory(input, part, session, answerLength(answer));
    if (remembered !== null)
      session = { ...session, delivered: { ...session.delivered, ...remembered.deliveredText } };
    const { step, selection, ruleText } = part;
    const memoryText = remembered?.text ?? "";
    if (selection.decision === "none" && memoryText === "") continue;
    const text = [ruleText, memoryText].filter((each) => each !== "").join("\n\n");
    answer[input.texts.length + index] = text;
    const delivery = selectionRecord(step.call, selection, remembered, memory, memoryText);
    if (delivery !== null) chosen.push({ call: step.call, delivery });
  }
  texts.push(...answer.slice(texts.length).filter((text) => text !== ""));
  return { session, denied, chosen, writtenRulesGiven };
}
