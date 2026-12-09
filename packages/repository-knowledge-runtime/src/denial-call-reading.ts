// ADR-0743 and ADR-0808: what the `tool_call` denials read of one tool call, the same for the
// pre-tool hook that refuses it and the after-the-fact audit that reads it again once it ran, so
// the audit finds exactly the calls the hook would have refused. A denial reads only the paths a
// call's structured fields name, never its command text.
import type { KnowledgeDeliveryReading, KnowledgeToolCall } from "@lervo/adapter-contract";
import type { KnowledgeRuleCallFacts } from "@lervo/repository-knowledge";

export interface DenialCallReading {
  /** What the call does, or none when the provider's reading failed on it. */
  calls: KnowledgeToolCall[];
  /** Whether the provider's reading classified the call. */
  classified: boolean;
  /** What the denials read: the paths the call names, null when that reading failed. */
  facts: Pick<KnowledgeRuleCallFacts, "namedPaths">;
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
  return {
    calls: calls?.value ?? [],
    classified: calls !== null,
    facts: { namedPaths: named?.value ?? null },
  };
}
