// ADR-1075: where the titles of the rules for every reply go for one reply's tool calls. A provider
// that runs a hook once after the calls an agent made together gives them there, once, right before
// the agent's next line. Two things have to hold before a call's own answer leaves them out: the
// settings that ran its hook register the batch hook too, and this session's provider was seen to
// run it, since an older provider ignores an event it does not know. Otherwise the call's answer
// keeps them. The batch hook gives them every time it runs, also when it is first seen: a mark can
// go between a call and its batch's end, and that batch would have none.
import { lstat, mkdir, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  withProcessCostScope,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import { defaultRepositoryRegistryPath } from "@lervo/repository-registry";

import { everyReplyEndingAt } from "./terminal-every-reply-rules.js";
import type { ParsedPreToolUseInput } from "./terminal-hook-contract.js";
import { knowledgeSessionKey } from "./terminal-knowledge-session.js";

/** One empty file per session whose provider ran the batch hook, whatever directory it works in. */
const BATCH_HOOK_SEEN_DIRECTORY = "batch-hook-seen";
/** Past `maximum` marks the oldest go until `rest` are left; a session without one is seen again. */
const KEPT_MARKS = { maximum: 512, rest: 384 } as const;
/** How old a mark grows before a batch renews it: its age only orders the marks that go first. */
const MARK_RENEWED_AFTER_MS = 60 * 60 * 1_000;

/** What the batch hook says when it cannot keep its mark; the system's own code follows ours. */
export const BATCH_HOOK_MARK_FAILURE = {
  code: "batch_hook_mark_failed",
  text: "Lervo could not keep the mark of this session's batch hook. The rule titles may repeat on each tool call, and the next batch tries again.",
} as const;

/** Next to the repository registry in the user state directory, as the launch records are. */
const marksDirectory = () =>
  resolve(dirname(defaultRepositoryRegistryPath()), BATCH_HOOK_SEEN_DIRECTORY);

const markOf = (provider: TerminalIntegrationProvider, providerSessionId: string) =>
  resolve(marksDirectory(), knowledgeSessionKey(provider, providerSessionId));

function batchHookSeen(
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
): Promise<boolean> {
  return lstat(markOf(provider, providerSessionId)).then(
    (found) => found.isFile(),
    () => false,
  );
}

/** Whether the batch hook gives the titles for this call, so the call's own answer leaves them out. */
export async function batchEndsWithTitles(
  input: Pick<ParsedPreToolUseInput, "batchHookRegistered" | "providerSessionId">,
  provider: TerminalIntegrationProvider,
): Promise<boolean> {
  return (
    input.batchHookRegistered === true && (await batchHookSeen(provider, input.providerSessionId))
  );
}

/**
 * What ends a call's answer, and the ending its record names. They differ only where the batch hook
 * gives the titles: the answer then ends with nothing, and the record names what ends its batch.
 */
export function callEndings(
  input: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  workingDirectory: string,
  now: Date,
  say: (line: string) => void,
): Record<"ending" | "recordedEnding", ReturnType<typeof everyReplyEndingAt>> {
  const recordedEnding = withProcessCostScope("every_reply_rules", () =>
    everyReplyEndingAt(workingDirectory, "pre_tool", now, say),
  );
  const ending = batchEndsWithTitles(input, provider).then((batch) =>
    batch ? null : recordedEnding,
  );
  return { ending, recordedEnding };
}

/**
 * Notes that the session's provider runs the batch hook, so that later calls leave their titles to
 * it. Rejects when the mark cannot be kept. A batch renews a mark older than an hour, so the marks
 * that go first are of sessions long at rest, and the other batches write nothing.
 */
export async function noteBatchHook(
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
): Promise<void> {
  const mark = markOf(provider, providerSessionId);
  const now = new Date();
  try {
    if (now.getTime() - (await lstat(mark)).mtimeMs < MARK_RENEWED_AFTER_MS) return;
    await utimes(mark, now, now);
    return;
  } catch (error) {
    // Not seen yet, or pruned since it was read: it is made below.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await mkdir(marksDirectory(), { recursive: true, mode: 0o700 });
  await writeFile(mark, "", { mode: 0o600 });
  await prune();
}

/** A resumed session may run in another version of its provider, so it is seen again. */
export function forgetBatchHook(
  provider: TerminalIntegrationProvider,
  providerSessionId: string,
): Promise<void> {
  return rm(markOf(provider, providerSessionId), { force: true });
}

async function prune(): Promise<void> {
  const directory = marksDirectory();
  const names = await readdir(directory);
  if (names.length <= KEPT_MARKS.maximum) return;
  const dated = await Promise.all(
    names.map(async (name) => ({
      name,
      usedAt: (await lstat(resolve(directory, name)).catch(() => null))?.mtimeMs ?? 0,
    })),
  );
  dated.sort((left, right) => left.usedAt - right.usedAt);
  for (const { name } of dated.slice(0, dated.length - KEPT_MARKS.rest))
    await rm(resolve(directory, name), { force: true });
}
