// ADR-0728: the second Lervo `PreToolUse` group answers the tools the knowledge handler does not
// send, such as `WebFetch`, `Agent`, or an MCP tool, so the rules for every reply end their answers
// too. It prints only those rules, by title (ADR-0822): no delivery selection, claim, or record.
// ADR-1075: the same handler ends each batch of tool calls with them once, and then neither group's
// calls repeat them.
import { HOOK_NO_ANSWER } from "@lervo/adapter-contract";
import {
  withProcessCostScope,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import {
  BATCH_HOOK_MARK_FAILURE,
  batchEndsWithTitles,
  noteBatchHook,
} from "./terminal-batch-ending.js";
import type { ParsedPostToolBatchInput, ParsedPreToolUseInput } from "./terminal-hook-contract.js";
import { everyReplyEndingAt } from "./terminal-every-reply-rules.js";
import { knowledgeReading } from "./terminal-knowledge-reading.js";
import type { CliIo } from "./types.js";

type HookIo = Pick<CliIo, "cwd" | "stdout" | "answer">;
type BatchHookIo = HookIo & Pick<CliIo, "stderr">;

/** The titles for the checkout the session works in, or null when there are none to give. */
function titlesAt(
  input: { readonly workingDirectory: string | null },
  io: HookIo,
  now: Date,
): Promise<string | null> {
  return withProcessCostScope("every_reply_rules", () =>
    everyReplyEndingAt(input.workingDirectory ?? io.cwd, "every_reply", now),
  ).then((ending) => ending?.text ?? null);
}

function give(io: HookIo, answer: string): void {
  if (io.answer === undefined) io.stdout(answer);
  else io.answer(answer);
}

export async function answerEveryReplyHook(
  input: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  io: HookIo,
  now: Date = new Date(),
): Promise<void> {
  const reading = knowledgeReading(provider);
  const titles =
    reading === null || (await batchEndsWithTitles(input, provider))
      ? null
      : await titlesAt(input, io, now);
  give(io, reading === null || titles === null ? HOOK_NO_ANSWER : reading.contextAnswer(titles));
}

/** The one answer after the tool calls of a reply. A mark that could not be kept is told. */
export async function answerBatchEnd(
  input: ParsedPostToolBatchInput,
  provider: TerminalIntegrationProvider,
  io: BatchHookIo,
  now: Date = new Date(),
): Promise<void> {
  const batchAnswer = knowledgeReading(provider)?.batchAnswer;
  if (batchAnswer === undefined) {
    give(io, HOOK_NO_ANSWER);
    return;
  }
  await noteBatchHook(provider, input.providerSessionId).catch((error: NodeJS.ErrnoException) => {
    const { code, text } = BATCH_HOOK_MARK_FAILURE;
    io.stderr(`${code} (${error.code ?? "unknown"}): ${text}\n`);
  });
  const titles = await titlesAt(input, io, now);
  give(io, titles === null ? HOOK_NO_ANSWER : batchAnswer(titles));
}
