// The conversations above a sub-conversation (ADR-0666), read from the host's launch records.
import { MAXIMUM_CONVERSATION_ANCESTORS } from "@lervo/session-host-contract";

/**
 * The conversations above the one with `parent`, nearest first: `parent`, the conversation that
 * one came from, and so on, through every lead record still kept, closed conversations included.
 * The walk stops at a conversation without a kept record or without a parent, at a cycle, or at
 * the list's bound.
 */
export function conversationAncestors(
  workspaceId: string,
  parent: string | undefined,
  parentOf: (workspaceId: string) => string | undefined,
): string[] {
  const ancestors: string[] = [];
  const seen = new Set([workspaceId]);
  for (
    let next = parent;
    next !== undefined && !seen.has(next) && ancestors.length < MAXIMUM_CONVERSATION_ANCESTORS;
    next = parentOf(next)
  ) {
    seen.add(next);
    ancestors.push(next);
  }
  return ancestors;
}
