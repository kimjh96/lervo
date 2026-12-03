// One session's running turn, as the core follows it: the last message the agent published.
import type { HostedDecodedContent, HostedDecodedEvent } from "@lervo/adapter-contract";

export interface SessionTurn {
  /** The agent message the turn ended with: the last one it published. */
  last: string | null;
  streaming: string | null;
}

/** Follows the agent's messages through one decoded event. */
export function followTurn(turn: SessionTurn, event: HostedDecodedEvent): void {
  const agentText = (content: HostedDecodedContent) =>
    content.kind === "agent_message" ? content.text : null;
  if (event.kind === "item") turn.last = agentText(event.content) ?? turn.last;
  else if (event.kind === "start") turn.streaming = agentText(event.content);
  else if (event.kind === "delta" && turn.streaming !== null) turn.streaming += event.text;
  else if (event.kind === "finish" && turn.streaming !== null) {
    turn.last = turn.streaming;
    turn.streaming = null;
  }
}
