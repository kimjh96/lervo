// ADR-0743 and ADR-0761: what the `tool_call` denials read of one tool call, the same for the
// pre-tool hook that refuses it and the after-the-fact audit that reads it again once it ran, so
// the audit finds exactly the calls the hook would have refused.
import type { KnowledgeDeliveryReading, KnowledgeToolCall } from "@lervo/adapter-contract";
import type { KnowledgeRuleCallFacts } from "@lervo/repository-knowledge";

export interface DenialCallReading {
  /** What the call does, or none when the provider's reading failed on it. */
  calls: KnowledgeToolCall[];
  /** Whether the provider's reading classified the call. */
  classified: boolean;
  /**
   * What the denials read. `actions` is null when the call is unclassified or the code it runs
   * could not be read, so a GitHub denial refuses it rather than let it pass unchecked.
   */
  facts: Pick<KnowledgeRuleCallFacts, "actions" | "githubUnread" | "namedPaths">;
  /**
   * Whether the call only reads GitHub and Lervo reads all of it; false when the reading failed,
   * so the audit of denied effects keeps a URL such a call printed (ADR-0761).
   */
  readsGitHubOnly: boolean;
}

/** One tool call as the denials read it; a reading that throws is a reading that failed. */
export function readCallForDenials(
  reading: KnowledgeDeliveryReading,
  toolName: string,
  input: unknown,
  workingDirectory: string,
  home: string,
): DenialCallReading {
  const attempt = <T>(read: () => T): { value: T } | null => {
    try {
      return { value: read() };
    } catch {
      return null;
    }
  };
  const calls = attempt(() => reading.toolCalls(toolName, input, workingDirectory));
  const named = attempt(() => reading.namedPaths(toolName, input, workingDirectory, home));
  const unread = attempt(() => reading.githubUnread(toolName, input));
  const actions = (calls?.value ?? []).flatMap((call) => (call.kind === "action" ? [call] : []));
  return {
    calls: calls?.value ?? [],
    classified: calls !== null,
    facts: {
      actions: calls !== null && unread !== null ? actions : null,
      githubUnread: unread?.value ?? null,
      namedPaths: named?.value ?? null,
    },
    readsGitHubOnly: attempt(() => reading.githubReadsOnly(toolName, input))?.value === true,
  };
}
