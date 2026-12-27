// ADR-0728: the second Lervo `PreToolUse` group answers the tools the knowledge handler does not
// send, such as `WebFetch`, `Agent`, or an MCP tool, so the rules for every reply end their answers
// too. It prints only those rules, by title (ADR-0822): no delivery selection, claim, or record.
import { HOOK_NO_ANSWER } from "@lervo/adapter-contract";
import {
  withProcessCostScope,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import type { ParsedPreToolUseInput } from "./terminal-hook-contract.js";
import { everyReplyEndingAt } from "./terminal-every-reply-rules.js";
import { knowledgeReading } from "./terminal-knowledge-reading.js";
import type { CliIo } from "./types.js";

export async function answerEveryReplyHook(
  input: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  io: Pick<CliIo, "cwd" | "stdout" | "answer">,
  now: Date = new Date(),
): Promise<void> {
  const reading = knowledgeReading(provider);
  const ending =
    reading === null
      ? null
      : await withProcessCostScope("every_reply_rules", () =>
          everyReplyEndingAt(input.workingDirectory ?? io.cwd, "every_reply", now),
        );
  const answer =
    reading === null || ending === null ? HOOK_NO_ANSWER : reading.contextAnswer(ending.text);
  if (io.answer === undefined) io.stdout(answer);
  else io.answer(answer);
}
