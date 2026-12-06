// One session's running turn, as the core follows it: the last message the agent published, and the
// messages of the turn that may name an agent.
import type { HostedDecodedContent, HostedDecodedEvent } from "@lervo/adapter-contract";

export interface SessionTurn {
  /** The agent message the turn ended with: the last one it published. */
  last: string | null;
  streaming: string | null;
  /**
   * Every message the turn published that holds an `@`, in order, the last one too: a turn that a
   * Stop hook held says more after an earlier message named an agent, and that name is the turn's as
   * much as one in its last words (pli_6e2c6336). A message without `@` names nobody, so it is not
   * kept; the turn's end clears the rest.
   */
  said: string[];
}

export function newSessionTurn(): SessionTurn {
  return { last: null, streaming: null, said: [] };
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

/** What the ended turn said, taken out of the session so the next turn starts with nothing. */
export function takeTurnWords(turn: SessionTurn): {
  readonly text: string | null;
  readonly said: readonly string[];
} {
  const words = { text: turn.last, said: turn.said };
  turn.last = null;
  turn.said = [];
  return words;
}
