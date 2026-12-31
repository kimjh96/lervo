// One session's running turn, as the core follows it: the last message the agent published, the
// messages of the turn that may name an agent or ended an answer, and the words a call carries.
import type { HostedDecodedContent, HostedDecodedEvent } from "@lervo/adapter-contract";

import { mentionedAgents } from "./room-mentions.js";
import type { TeamAgent } from "./workspace-participants.js";

export interface SessionTurn {
  /** The agent message the turn ended with: the last one it published. */
  last: string | null;
  streaming: string | null;
  /**
   * Every message the turn published that holds an `@` or ended a model answer, in order, the last
   * one too: a turn that a Stop hook held says more after an earlier message named an agent, and
   * that name is the turn's as much as one in its last words (pli_6e2c6336). Any other message
   * names nobody and was not shown as an answer, so it is not kept; the turn's end clears the rest.
   */
  said: string[];
  /**
   * The messages that ended a model answer, as the provider tells: each one the conversation showed
   * as an answer, also when a Stop hook then held the turn (pli_f04ac257).
   */
  shown: string[];
}

export function newSessionTurn(): SessionTurn {
  return { last: null, streaming: null, said: [], shown: [] };
}

function published(turn: SessionTurn, text: string): void {
  turn.last = text;
  if (text.includes("@") && turn.said.at(-1) !== text) turn.said.push(text);
}

/** Follows the agent's messages through one decoded event. */
export function followTurn(turn: SessionTurn, event: HostedDecodedEvent): void {
  const agentText = (content: HostedDecodedContent) =>
    content.kind === "agent_message" ? content.text : null;
  if (event.kind === "item") {
    const text = agentText(event.content);
    if (text !== null) published(turn, text);
  } else if (event.kind === "start") turn.streaming = agentText(event.content);
  else if (event.kind === "delta" && turn.streaming !== null) turn.streaming += event.text;
  else if (event.kind === "finish" && turn.streaming !== null) {
    published(turn, turn.streaming);
    turn.streaming = null;
  }
}

/**
 * A message the turn published ended a model answer. The provider tells after the message came,
 * so it joins the turn's kept messages then.
 */
export function answerEnded(turn: SessionTurn, text: string): void {
  if (!turn.said.includes(text)) turn.said.push(text);
  if (!turn.shown.includes(text)) turn.shown.push(text);
}

/** What a turn said: its last message, the messages it kept, and those that ended an answer. */
export interface TurnMessages {
  readonly text: string | null;
  readonly said: readonly string[];
  readonly shown: readonly string[];
}

/** What the ended turn said, taken out of the session so the next turn starts with nothing. */
export function takeTurnWords(turn: SessionTurn): TurnMessages {
  const words = { text: turn.last, said: turn.said, shown: turn.shown };
  turn.last = null;
  turn.said = [];
  turn.shown = [];
  return words;
}

type TurnChange = "turn_started" | "turn_finished";

/** Each start and end of a turn among `events`, in order. */
export function turnChanges(events: readonly HostedDecodedEvent[]): readonly TurnChange[] {
  return events.flatMap((event) =>
    event.kind === "status" && (event.event === "turn_started" || event.event === "turn_finished")
      ? [event.event]
      : [],
  );
}

/**
 * Follows the turn that ends first in `events` to its end and forgets what it said: its end was
 * judged before it came. Answers the events after that end, and of `answers` those that this turn
 * did not say.
 */
export function leaveTurn(
  turn: SessionTurn,
  events: readonly HostedDecodedEvent[],
  answers: readonly string[],
): { readonly events: readonly HostedDecodedEvent[]; readonly answers: readonly string[] } {
  const end = events.findIndex(
    (event) => event.kind === "status" && event.event === "turn_finished",
  );
  const its = end === -1 ? events : events.slice(0, end + 1);
  const words = new Set([turn.last]);
  for (const event of its) {
    followTurn(turn, event);
    words.add(turn.last);
  }
  takeTurnWords(turn);
  return { events: events.slice(its.length), answers: answers.filter((text) => !words.has(text)) };
}

/** Whether a message holds words meant for another agent. */
export type Addressed = (text: string) => boolean;

/** Whether a message names a team agent other than `self`: words meant for that agent. */
export function addressedBy(
  team: readonly Pick<TeamAgent, "agentId" | "displayName">[],
  self: string | null,
): Addressed {
  return (text) => mentionedAgents(text, team).some((agentId) => agentId !== self);
}

/**
 * The words a call carries from a turn: each earlier message that ended a model answer or names
 * another agent, then the message the turn ended with. A Stop hook holds a turn after its answer is
 * shown, and the agent then acts and ends without more words (ADR-0878); a turn whose last
 * message came after the hold would otherwise leave the called agent without the words, named or
 * not (pli_f04ac257). Null when the turn said nothing.
 */
export function callWords(
  { text: last, said, shown }: TurnMessages,
  addressed: Addressed,
): string | null {
  const words = said.filter((text) => text !== last && (shown.includes(text) || addressed(text)));
  if (last !== null) words.push(last);
  return words.length === 0 ? null : words.join("\n\n");
}
