// ADR-0743 and ADR-0761: what the `tool_call` denials read of one tool call, the same for the
// pre-tool hook that refuses it and the after-the-fact audit that reads it again once it ran, so
// the audit finds exactly the calls the hook would have refused. The audit also gives each call
// the files the turn's earlier calls surely wrote, so a script one call writes and a later call
// runs is read as the later call's code, which the hook, reading one call alone, cannot do.
import type {
  KnowledgeDeliveryReading,
  KnowledgeToolCall,
  KnowledgeWrittenFile,
} from "@lervo/adapter-contract";
import type { KnowledgeRuleCallFacts } from "@lervo/repository-knowledge";

/** The most text of earlier writes one turn's audit keeps; a file past it is kept unread. */
const MAXIMUM_WRITTEN_CHARACTERS = 256 * 1024;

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

/**
 * One tool call as the denials read it; a reading that throws is a reading that failed. `written`
 * are the files earlier calls of the same turn surely wrote, which only the audit knows.
 */
export function readCallForDenials(
  reading: KnowledgeDeliveryReading,
  toolName: string,
  input: unknown,
  workingDirectory: string,
  home: string,
  written: readonly KnowledgeWrittenFile[] = [],
): DenialCallReading {
  const attempt = <T>(read: () => T): { value: T } | null => {
    try {
      return { value: read() };
    } catch {
      return null;
    }
  };
  const calls = attempt(() => reading.toolCalls(toolName, input, workingDirectory, written));
  const named = attempt(() => reading.namedPaths(toolName, input, workingDirectory, home));
  const unread = attempt(() => reading.githubUnread(toolName, input, written));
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

/**
 * Adds the files a call that ran surely wrote to `written`, the files the turn's calls wrote so
 * far, for the calls after it (ADR-0761). A file written again is kept once; once the turn's kept
 * text passes `MAXIMUM_WRITTEN_CHARACTERS`, a file is kept without its text, as one whose text the
 * call did not show: a GitHub denial then refuses a later call that runs it. A file written over is
 * kept with its earlier text too, so a later run reads both. A reading that throws adds nothing.
 */
export function addWrittenFiles(
  reading: KnowledgeDeliveryReading,
  toolName: string,
  input: unknown,
  written: KnowledgeWrittenFile[],
): void {
  let files: KnowledgeWrittenFile[];
  try {
    files = reading.writtenFiles(toolName, input, written);
  } catch {
    return;
  }
  let kept = written.reduce((total, file) => total + (file.content?.length ?? 0), 0);
  for (const file of files) {
    const fits = file.content !== null && kept + file.content.length <= MAXIMUM_WRITTEN_CHARACTERS;
    const entry = fits ? file : { ...file, content: null };
    if (
      written.some(
        (old) =>
          old.name === entry.name && old.path === entry.path && old.content === entry.content,
      )
    )
      continue;
    written.push(entry);
    kept += entry.content?.length ?? 0;
  }
}
