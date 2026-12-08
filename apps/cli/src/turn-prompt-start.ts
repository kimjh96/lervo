// Where a turn without an open-turn marker starts in its transcript: the line of the prompt that
// started it (pli_95cff379). A prompt answered from the cached base, or degraded before its context
// was prepared, opens no marker; turn judgment names such a turn by its prompt (delivery spec), and
// the checks at `Stop` that read the turn's words start from the same line.
import { lstat } from "node:fs/promises";

import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import { findTurnPrompt } from "@lervo/repository-knowledge-runtime";

import { knowledgeReading } from "./terminal-knowledge-reading.js";

/**
 * Where the last line the provider's adapter names a turn's prompt starts in the transcript, read
 * back from its end now; null when the adapter names no prompt (`turnPrompt`, Codex today), the
 * transcript is not a file, or no prompt is found.
 */
export async function turnPromptStart(
  provider: TerminalIntegrationProvider,
  transcriptPath: string,
): Promise<number | null> {
  const reading = knowledgeReading(provider);
  const turnPrompt = reading?.turnPrompt;
  if (reading === null || turnPrompt === undefined) return null;
  const stats = await lstat(transcriptPath).catch(() => null);
  if (!stats?.isFile()) return null;
  const prompt = await findTurnPrompt(transcriptPath, stats.size, (line) =>
    turnPrompt.call(reading, line),
  ).catch(() => null);
  return prompt?.offset ?? null;
}
