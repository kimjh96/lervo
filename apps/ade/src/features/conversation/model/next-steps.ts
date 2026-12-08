// The records an agent's turn named as its next steps, as the core's `work_next` line says them
// (ADR-0731; Lervo ADE rooms, "Next steps").
import type { ConversationItem } from "@lervo/session-host-contract";

import type { BackedName } from "./backed-work";
import { turnLines } from "./turn-lines";

/** The most values one `work_next` line carries (core-link contract). */
export const STEPS_CARRIED = 16;

/** One named record, as the line carries it. */
export interface NextStep {
  readonly itemId: string;
  /** The agent that gave the record; null when a person did, or the core did not say. */
  readonly requesterId: string | null;
  /** The agent that holds it now; null when a person does, or the core did not say. */
  readonly holderId: string | null;
  /** Its title as the turn ended; null from a core that sent the record alone. */
  readonly title: string | null;
}

/** What one turn named, under its last agent message. */
export interface NamedSteps {
  /** The agent whose turn it was; null when unknown. */
  readonly sender: string | null;
  readonly steps: readonly NextStep[];
  /** When the core said them: the time of its `work_next` line. */
  readonly atMs: number;
}

const agentOf = (value: string | undefined): string | null =>
  value === undefined || value === "-" ? null : value;

/**
 * One value, `<item> <requester|-> <holder|-> <title>`, where `-` is a person; a core before the
 * title sent `<item>` alone.
 */
export function stepOf(value: string): NextStep | null {
  const [itemId, requester, holder, ...title] = value.split(" ");
  if (itemId === undefined || itemId === "") return null;
  return {
    itemId,
    requesterId: agentOf(requester),
    holderId: agentOf(holder),
    title: requester === undefined ? null : title.join(" "),
  };
}

function stepsOf(parameters: Readonly<Record<string, unknown>>): NextStep[] {
  const steps: NextStep[] = [];
  for (let index = 0; index < STEPS_CARRIED; index += 1) {
    const value = parameters[`next${index}`];
    const step = typeof value === "string" ? stepOf(value) : null;
    if (step !== null && !steps.some(({ itemId }) => itemId === step.itemId)) steps.push(step);
  }
  return steps;
}

/**
 * The steps each turn named, by the item ID of the turn's last agent message. A later line about
 * the same turn replaces an earlier one; a line that names none leaves the message with no steps,
 * so it shows nothing. `senderOf` names the agent of an item.
 */
export function namedSteps(
  items: readonly ConversationItem[],
  senderOf: (itemId: string) => string | null,
): Map<string, NamedSteps> {
  const named = new Map<string, NamedSteps>();
  for (const { line, messages } of turnLines(items, "work_next")) {
    const last = messages.at(-1);
    if (last === undefined) continue;
    named.set(last, {
      sender: senderOf(last),
      steps: stepsOf(line.parameters),
      atMs: line.createdAtMs,
    });
  }
  return named;
}

/**
 * Which change a step's popover reads: the one the agent that gave the record made, so it says what
 * was asked and when it is done, to the agent that holds it. A person who gave or holds the record
 * is a null party, which only a core that reads people answers (`readsPeople`): it reads the change
 * that created the record, and the status for that person. Null, so the step stays words, for a
 * person party without it, since standing in an agent for the person would show that agent as the
 * giver and its own newest change as what was given (Bora, #1476), and for a value from a core
 * before the title, which names no one.
 */
export function stepRead(
  step: NextStep,
  named: NamedSteps,
  readsPeople: boolean,
): BackedName | null {
  const { requesterId: from, holderId: to } = step;
  if (step.title === null) return null;
  if ((from === null || to === null) && !readsPeople) return null;
  return { itemId: step.itemId, from, to, atMs: named.atMs };
}
