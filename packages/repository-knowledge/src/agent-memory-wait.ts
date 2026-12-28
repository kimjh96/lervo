/** What an open commitment waits on: the events it may name, and what a well-formed wait says. */
import { AGENT_ID, WORKSPACE_ID } from "./agent-memory-ids.js";
import type { Anchor } from "./anchor-check.js";

/**
 * Every event a stored commitment's wait may name. Only `room_answered` is still taken: Lervo no
 * longer watches pull requests, checks, reviews, or tags to wake an agent (ADR-0700). The others
 * stay readable, so a wait recorded before that is found and settled, never lost.
 */
export const AGENT_MEMORY_WAIT_EVENTS = [
  "ci_completed",
  "review_commented",
  "pr_merged",
  "pr_closed",
  "tag_published",
  "room_answered",
] as const;
export type AgentMemoryWaitEvent = (typeof AGENT_MEMORY_WAIT_EVENTS)[number];

/**
 * What an open commitment waits on. `room_answered` names the agent whose answer is awaited, and
 * the conversation, and no anchor; only an answer strictly after `since` ends it. `since` is when
 * the wait began: when the agent recorded it, or when the turn it was captured from started. A
 * hand-off not finished leaves the wait unchecked as `handoff_incomplete`. Any other event is a
 * retired wait (`agentMemoryWaitRetired`) and names the pull request or tag it was on.
 */
export interface AgentMemoryWait {
  event: AgentMemoryWaitEvent;
  anchor: Anchor | null;
  /** For `room_answered`: the agent whose answer is awaited. */
  fromAgentId: string | null;
  /** For `room_answered`: the conversation the answer comes in, when known. */
  conversationId: string | null;
  since: string;
}

/**
 * Whether the wait is on an event Lervo no longer watches (ADR-0700). It stays stored, and nothing
 * ends it, wakes its holder, or refuses a turn over it; ADR-0700 moves it to a work record.
 */
export const agentMemoryWaitRetired = (wait: AgentMemoryWait): boolean =>
  wait.event !== "room_answered";

/** Why `wait` is not a well-formed wait, or null when it is. */
export function agentMemoryWaitProblem(wait: AgentMemoryWait): string | null {
  if (!AGENT_MEMORY_WAIT_EVENTS.includes(wait.event))
    return `A wait is on one of ${AGENT_MEMORY_WAIT_EVENTS.join(", ")}.`;
  if (!Number.isFinite(Date.parse(wait.since))) return "A wait names when it began.";
  if (wait.event === "room_answered")
    return wait.fromAgentId !== null && AGENT_ID.test(wait.fromAgentId) && wait.anchor === null
      ? wait.conversationId === null || WORKSPACE_ID.test(wait.conversationId)
        ? null
        : "A wait's conversation is a Lervo conversation ID."
      : "A wait for an answer names the agent it waits on, and no anchor.";
  const anchored =
    wait.event === "tag_published"
      ? wait.anchor?.kind === "tag"
      : wait.anchor?.kind === "pull_request";
  return anchored && wait.fromAgentId === null
    ? null
    : `A wait on ${wait.event} names its ${wait.event === "tag_published" ? "tag" : "pull request"}.`;
}
