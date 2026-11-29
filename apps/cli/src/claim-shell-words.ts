// The shell words a refusal names (Lervo ADE coordination, "The message"): for a shell command,
// the words Lervo read as the paths it writes, so an agent sees when a script or an option value
// was taken for a path.
import { MAX_CLAIM_REASON_CHARACTERS, type HostedWriteIntent } from "@lervo/adapter-contract";

import { listedPaths } from "./claim-message.js";

/** The words of a shell command that Lervo read as its targets, once each; none for a file tool. */
export function shellWordsOf(intent: HostedWriteIntent): string[] {
  if (intent.toolClass !== "shell") return [];
  return [
    ...new Set(
      intent.targets.flatMap((target) => (target.operand === undefined ? [] : [target.operand])),
    ),
  ];
}

/**
 * `message` with a closing sentence naming `words`, within the adapter's 2,048 characters. The
 * sentence is kept whole and the message before it shortened, since the words explain a refusal
 * that names a path the agent never meant to write.
 */
export function withShellWords(message: string, words: readonly string[]): string {
  if (words.length === 0) return message;
  const read = ` Lervo read ${listedPaths(words)} in the command as paths.`;
  if (message.length + read.length <= MAX_CLAIM_REASON_CHARACTERS) return `${message}${read}`;
  return `${message.slice(0, Math.max(0, MAX_CLAIM_REASON_CHARACTERS - read.length - 1))}…${read}`;
}
