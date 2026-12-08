// ADR-0738, "What is judged": the turn's words and classified actions, read from the provider's
// transcript through its adapter. Core never parses a transcript: the adapter's `turnMessages`
// returns the agent's messages and tool calls, and its `toolCalls` classifies each call into the
// paths it read and wrote and the consequential actions it ran. File contents and tool output are
// never read into the evidence. The first and second `Stop` and the resident's idle pass read a
// turn this way.
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";

import type { KnowledgeDeliveryReading, KnowledgeToolCall } from "@lervo/adapter-contract";
import type { KnowledgeDeliveryTrigger, OwnerRuleTurnEvidence } from "@lervo/repository-knowledge";

/** The most of a turn's transcript a judgment reads (ADR-0738). */
export const TURN_TRANSCRIPT_BYTES = 1024 * 1024;
/** Each action's text, and all of them together (ADR-0738, "Bounds"). */
export const TURN_ACTION_CHARACTERS = 300;
export const TURN_ACTIONS_CHARACTERS = 8000;
/** Each context Lervo gave the agent, and all of them together (ADR-0798). */
export const TURN_GIVEN_CONTEXT_CHARACTERS = 4000;
export const TURN_GIVEN_CONTEXTS_CHARACTERS = 8000;

export interface TurnTranscript {
  lines: string[];
  /** The transcript's size when read: where the turn's range ends. */
  end: number;
  /** The turn's range was longer than `TURN_TRANSCRIPT_BYTES`, so its earliest lines were not read. */
  earlierNotRead: boolean;
}

/**
 * The turn's transcript from `start` to its end, whole lines only, at most the last 1 MiB of it;
 * null when it cannot be read safely or `start` lies past its end.
 */
export async function readTurnTranscript(
  path: string,
  start: number,
  end?: number,
): Promise<TurnTranscript | null> {
  if (!isAbsolute(path)) return null;
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stats = await handle.stat();
    if (!stats.isFile()) return null;
    const until = Math.min(end ?? stats.size, stats.size);
    if (start > until) return null;
    const from = Math.max(start, until - TURN_TRANSCRIPT_BYTES);
    const buffer = Buffer.alloc(until - from);
    await handle.read(buffer, 0, buffer.length, from);
    const lines = buffer.toString("utf8").split("\n");
    // A cut range starts inside a line, which is not whole.
    if (from > start) lines.shift();
    return { lines, end: until, earlierNotRead: from > start };
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/** How far back from a turn's end its prompt is looked for (ADR-0738). */
export const TURN_PROMPT_SEARCH_BYTES = 16 * 1024 * 1024;
const TURN_PROMPT_CHUNK_BYTES = 1024 * 1024;

/**
 * The last line before `end` that `turnPrompt` names as a turn's prompt, with its ID and where it
 * starts, looked for backwards over at most the last `TURN_PROMPT_SEARCH_BYTES`, whole lines only;
 * null when none is found there or the transcript cannot be read safely. The adapter reads each
 * line; this only splits the file into lines.
 */
export async function findTurnPrompt(
  path: string,
  end: number,
  turnPrompt: (line: string) => string | null,
): Promise<{ id: string; offset: number } | null> {
  if (!isAbsolute(path)) return null;
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stats = await handle.stat();
    if (!stats.isFile()) return null;
    let until = Math.min(end, stats.size);
    const floor = Math.max(0, until - TURN_PROMPT_SEARCH_BYTES);
    // The bytes read after the nearest newline so far, in file order: the end of the line before.
    let tail: Buffer[] = [];
    // What follows the last newline before `end` is no whole line: the end cut it, or it is being
    // written.
    let cut = true;
    const named = (parts: Buffer[]) => {
      const line = Buffer.concat(parts).toString("utf8");
      const whole = !cut;
      cut = false;
      return !whole || line.trim() === "" ? null : turnPrompt(line);
    };
    while (until > floor) {
      const from = Math.max(floor, until - TURN_PROMPT_CHUNK_BYTES);
      const chunk = Buffer.alloc(until - from);
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, from);
      if (bytesRead !== chunk.length) return null;
      let lineEnd = chunk.length;
      for (let at = chunk.lastIndexOf(0x0a, lineEnd - 1); at !== -1;) {
        const id = named([chunk.subarray(at + 1, lineEnd), ...tail]);
        tail = [];
        if (id !== null) return { id, offset: from + at + 1 };
        lineEnd = at;
        // A negative offset would search from the chunk's end again.
        at = at === 0 ? -1 : chunk.lastIndexOf(0x0a, at - 1);
      }
      tail = [chunk.subarray(0, lineEnd), ...tail];
      until = from;
    }
    // Only the file's first line is whole without a newline before it.
    const id = until === 0 ? named(tail) : null;
    return id === null ? null : { id, offset: 0 };
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

function shown(path: string, executionRoot: string): string {
  const inside = relative(executionRoot, path);
  return inside === "" ? "." : inside.startsWith("..") || isAbsolute(inside) ? path : inside;
}

/** One classified call as the judgment reads it. */
export function turnActionText(call: KnowledgeToolCall, executionRoot: string): string {
  const text =
    call.kind === "action"
      ? [
          call.action,
          call.hooksSkipped === true ? "without Git hooks" : null,
          call.pullRequest === undefined ? null : `pull request #${call.pullRequest}`,
          call.branch === undefined ? null : `branch ${call.branch}`,
          call.repository === undefined ? null : `repository ${call.repository}`,
          call.targetUnknown === true ? "target unknown" : null,
        ]
          .filter((part) => part !== null)
          .join(", ")
      : `${call.kind} ${call.paths.map((path) => shown(path, executionRoot)).join(", ")}`;
  return text.length <= TURN_ACTION_CHARACTERS
    ? text
    : `${text.slice(0, TURN_ACTION_CHARACTERS - 1)}…`;
}

/**
 * The judgment's evidence of one turn. With `lines` and a reading that has `turnMessages`, every
 * message and action of the turn; otherwise the last message alone. The last message the provider
 * reported is added when the transcript does not yet end with it. Messages are never cut.
 */
export function turnJudgmentEvidence(input: {
  reading: KnowledgeDeliveryReading | null;
  transcript: TurnTranscript | null;
  lastMessage: string | null;
  executionRoot: string;
  openWork: OwnerRuleTurnEvidence["openWork"];
}): OwnerRuleTurnEvidence {
  const last = input.lastMessage?.trim() ? input.lastMessage : null;
  const turnMessages = input.reading?.turnMessages;
  if (turnMessages === undefined || input.transcript === null)
    return {
      basis: "last_message",
      messages: last === null ? [] : [last],
      actions: [],
      actionsNotShown: 0,
      earlierTurnNotRead: false,
      openWork: input.openWork,
      givenContext: [],
    };
  const messages: string[] = [];
  const actions: string[] = [];
  let characters = 0;
  let actionsNotShown = 0;
  for (const entry of turnMessages.call(input.reading, input.transcript.lines)) {
    if (entry.kind === "text") {
      messages.push(entry.text);
      continue;
    }
    const calls = input.reading!.toolCalls(entry.toolName, entry.input, input.executionRoot);
    for (const call of calls) {
      const text = turnActionText(call, input.executionRoot);
      if (actionsNotShown > 0 || characters + text.length > TURN_ACTIONS_CHARACTERS) {
        actionsNotShown += 1;
        continue;
      }
      characters += text.length;
      actions.push(text);
    }
  }
  if (last !== null && messages.at(-1)?.trim() !== last.trim()) messages.push(last);
  return {
    basis: "turn",
    messages,
    actions,
    actionsNotShown,
    earlierTurnNotRead: input.transcript.earlierNotRead,
    openWork: input.openWork,
    givenContext: givenContext(input.reading!.turnPromptContexts?.(input.transcript.lines) ?? []),
  };
}

/**
 * The contexts Lervo gave the agent in the turn, in order, each cut to
 * `TURN_GIVEN_CONTEXT_CHARACTERS`; the newest are kept when together they would pass
 * `TURN_GIVEN_CONTEXTS_CHARACTERS`, since the context given with the turn's own prompt is the
 * one its rules are about (ADR-0798).
 */
function givenContext(contexts: readonly string[]): string[] {
  const kept: string[] = [];
  let characters = 0;
  for (const context of [...contexts].reverse()) {
    const text =
      context.length <= TURN_GIVEN_CONTEXT_CHARACTERS
        ? context
        : `${context.slice(0, TURN_GIVEN_CONTEXT_CHARACTERS - 1)}…`;
    if (characters + text.length > TURN_GIVEN_CONTEXTS_CHARACTERS) break;
    characters += text.length;
    kept.unshift(text);
  }
  return kept;
}

/**
 * What the turn's tool calls select rules by (ADR-0738, "Against which rules"): each consequential
 * action it ran, and each write, by repository-relative path. Reads select no rule here.
 */
export function turnJudgmentTriggers(input: {
  reading: KnowledgeDeliveryReading | null;
  transcript: TurnTranscript | null;
  executionRoot: string;
}): KnowledgeDeliveryTrigger[] {
  const turnMessages = input.reading?.turnMessages;
  if (turnMessages === undefined || input.transcript === null) return [];
  const triggers: KnowledgeDeliveryTrigger[] = [];
  for (const entry of turnMessages.call(input.reading, input.transcript.lines)) {
    if (entry.kind !== "tool") continue;
    for (const call of input.reading!.toolCalls(entry.toolName, entry.input, input.executionRoot)) {
      if (call.kind === "action") triggers.push({ kind: "action", action: call.action });
      else if (call.kind === "write")
        triggers.push({
          kind: "write",
          paths: call.paths
            .map((path) => relative(input.executionRoot, path))
            .filter((path) => path !== "" && !path.startsWith("..") && !isAbsolute(path)),
        });
    }
  }
  return triggers;
}
