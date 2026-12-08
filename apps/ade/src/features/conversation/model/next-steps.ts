// The records an agent's turn named as its next steps, as the core's `work_next` line says them
// (ADR-0731; Lervo ADE rooms, "Next steps").
import type { ConversationItem } from "@lervo/session-host-contract";

import type { BackedName } from "./backed-work";
import { turnLines } from "./turn-lines";

/** The most values one `work_next` line carries (core-link contract). */
export const STEPS_CARRIED = 16;

/**
 * A party a step names: an agent by its ID, the person in the conversation (`-`), Lervo (`lervo`),
 * or a party the value does not say, from a core before the title or a newer kind of party. `-`
 * is the person only from a core that reads people (`work.read_people`); an older core wrote `-`
 * for Lervo too, so a surface without it must not name the person (Bora, #1501).
 */
export type StepParty =
  | { readonly kind: "agent"; readonly agentId: string }
  | { readonly kind: "person" }
  | { readonly kind: "lervo" }
  | { readonly kind: "unknown" };

/** One named record, as the line carries it. */
export interface NextStep {
  readonly itemId: string;
  /** Who gave the record. */
  readonly requester: StepParty;
  /** Who holds it now. */
  readonly holder: StepParty;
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

const AGENT_ID = /^agt_\S+$/u;

const partyOf = (value: string | undefined): StepParty => {
  if (value === "-") return { kind: "person" };
  if (value === "lervo") return { kind: "lervo" };
  return value !== undefined && AGENT_ID.test(value)
    ? { kind: "agent", agentId: value }
    : { kind: "unknown" };
};

/**
 * One value, `<item> <requester> <holder> <title>`, where a party is an agent's ID, `-` for the
 * person, or `lervo` for Lervo; a core before the title sent `<item>` alone.
 */
export function stepOf(value: string): NextStep | null {
  const [itemId, requester, holder, ...title] = value.split(" ");
  if (itemId === undefined || itemId === "") return null;
  return {
    itemId,
    requester: partyOf(requester),
    holder: partyOf(holder),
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
 * The party a step's popover reads: an agent's ID, or null for the person, which only a core that
 * reads people answers (`readsPeople`). Undefined when the popover cannot name the party: Lervo,
 * which `work.read` does not read, a party the value does not say, or the person without
 * `readsPeople`, when `-` may still be Lervo.
 */
function readParty(party: StepParty, readsPeople: boolean): string | null | undefined {
  if (party.kind === "agent") return party.agentId;
  return party.kind === "person" && readsPeople ? null : undefined;
}

/**
 * Which change a step's popover reads: the one the agent that gave the record made, so it says what
 * was asked and when it is done, to the agent that holds it. A person who gave or holds the record
 * is a null party, which only a core that reads people answers (`readsPeople`): it reads the change
 * that created the record, and the status for that person. Null, so the step stays words, for a
 * party the popover cannot name (`readParty`), since standing in an agent for it would show that
 * agent as the giver and its own newest change as what was given (Bora, #1476), and calling Lervo
 * "You" would say the person gave work they never gave (Bora, #1501).
 */
export function stepRead(
  step: NextStep,
  named: NamedSteps,
  readsPeople: boolean,
): BackedName | null {
  if (step.title === null) return null;
  const from = readParty(step.requester, readsPeople);
  const to = readParty(step.holder, readsPeople);
  if (from === undefined || to === undefined) return null;
  return { itemId: step.itemId, from, to, atMs: named.atMs };
}
