// ADR-0738, "What is judged": the turn's words and tool calls, read from the provider's transcript
// through its adapter. Core never parses a transcript: the adapter's `turnMessages` returns the
// agent's messages and tool calls, and its `turnCall` gives each call as the agent wrote it, a
// shell command whole (ADR-0808). File contents and tool output are never read into the evidence.
// The first and second `Stop` and the resident's idle pass read a turn this way.
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";

import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import type { KnowledgeDeliveryTrigger, OwnerRuleTurnEvidence } from "@lervo/repository-knowledge";

import type { TurnWrittenRecord } from "./owner-rule-turn-written-records.js";

/** The most of a turn's transcript a judgment reads (ADR-0738). */
export const TURN_TRANSCRIPT_BYTES = 1024 * 1024;
/** Each action's text, and all of them together (ADR-0738, "Bounds"). */
export const TURN_ACTION_CHARACTERS = 300;
export const TURN_ACTIONS_CHARACTERS = 8000;

export interface TurnTranscript {
  lines: string[];
  /** Where each of `lines` starts in the transcript, in bytes: the place a judgment names. */
  starts: number[];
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
  const read = await readTurnTranscriptOutcome(path, start, end);
  return read.status === "read" ? read.transcript : null;
}

/**
 * What reading a turn's transcript came to. `unreadable`: these bytes can never be read as the
 * turn's words, because the path is relative, names nothing (`ENOENT`, `ENOTDIR`), is a link or
 * no regular file, or ends before `start`. `failed`: the read itself failed, for example a denied
 * permission or no free descriptor, which can pass, so the same read may succeed later (ADR-0852).
 */
export type TurnTranscriptRead =
  | { status: "read"; transcript: TurnTranscript }
  | { status: "unreadable" }
  | { status: "failed"; code: string | null };

/** Errors that say the path names no file to read, so trying again reads nothing either. */
const TRANSCRIPT_GONE = new Set(["ENOENT", "ENOTDIR", "ELOOP"]);

export async function readTurnTranscriptOutcome(
  path: string,
  start: number,
  end?: number,
): Promise<TurnTranscriptRead> {
  if (!isAbsolute(path)) return { status: "unreadable" };
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stats = await handle.stat();
    if (!stats.isFile()) return { status: "unreadable" };
    const until = Math.min(end ?? stats.size, stats.size);
    if (start > until) return { status: "unreadable" };
    const from = Math.max(start, until - TURN_TRANSCRIPT_BYTES);
    const buffer = Buffer.alloc(until - from);
    await handle.read(buffer, 0, buffer.length, from);
    const lines: string[] = [];
    const starts: number[] = [];
    // A cut range starts inside a line, which is not whole.
    let at = from > start ? buffer.indexOf(0x0a) + 1 : 0;
    if (at === 0 && from > start) at = buffer.length + 1;
    while (at <= buffer.length) {
      const next = buffer.indexOf(0x0a, at);
      const lineEnd = next === -1 ? buffer.length : next;
      lines.push(buffer.toString("utf8", at, lineEnd));
      starts.push(from + at);
      at = lineEnd + 1;
    }
    return {
      status: "read",
      transcript: { lines, starts, end: until, earlierNotRead: from > start },
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? null;
    return code !== null && TRANSCRIPT_GONE.has(code)
      ? { status: "unreadable" }
      : { status: "failed", code };
  } finally {
    await handle?.close();
  }
}

/** How far back a line is looked for, such as a turn's prompt from its end (ADR-0738). */
export const TURN_PROMPT_SEARCH_BYTES = 16 * 1024 * 1024;
const TURN_PROMPT_CHUNK_BYTES = 1024 * 1024;

/**
 * The last line before `end` that `turnPrompt` names as a turn's prompt, as `findLineBefore`; null
 * also when the transcript cannot be read, since the turn is then judged on its last message.
 */
export async function findTurnPrompt(
  path: string,
  end: number,
  turnPrompt: (line: string) => string | null,
): Promise<{ id: string; offset: number } | null> {
  const found = await findLineBefore(path, end, turnPrompt).catch(() => null);
  return found === null ? null : { id: found.value, offset: found.offset };
}

/**
 * The last line before `end` that `read` answers for, with its answer and where the line starts,
 * looked for backwards over at most the last `TURN_PROMPT_SEARCH_BYTES`, whole lines only; null
 * when none is found there. A transcript that cannot be read safely rejects: a line not read is not
 * a line that is not there. The adapter reads each line; this only splits the file into lines.
 */
export async function findLineBefore<T>(
  path: string,
  end: number,
  read: (line: string) => T | null,
): Promise<{ value: T; offset: number } | null> {
  if (!isAbsolute(path)) throw new Error("The transcript path is not absolute.");
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new Error("The transcript is not a regular file.");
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
      return !whole || line.trim() === "" ? null : read(line);
    };
    while (until > floor) {
      const from = Math.max(floor, until - TURN_PROMPT_CHUNK_BYTES);
      const chunk = Buffer.alloc(until - from);
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, from);
      if (bytesRead !== chunk.length) throw new Error("The transcript was cut while it was read.");
      let lineEnd = chunk.length;
      for (let at = chunk.lastIndexOf(0x0a, lineEnd - 1); at !== -1;) {
        const value = named([chunk.subarray(at + 1, lineEnd), ...tail]);
        tail = [];
        if (value !== null) return { value, offset: from + at + 1 };
        lineEnd = at;
        // A negative offset would search from the chunk's end again.
        at = at === 0 ? -1 : chunk.lastIndexOf(0x0a, at - 1);
      }
      tail = [chunk.subarray(0, lineEnd), ...tail];
      until = from;
    }
    // Only the file's first line is whole without a newline before it.
    const value = until === 0 ? named(tail) : null;
    return value === null ? null : { value, offset: 0 };
  } finally {
    await handle.close();
  }
}

/**
 * One tool call as the judgment reads it (ADR-0808): the call as the agent wrote it, which the
 * adapter gives with the file content a file tool writes left out. Nothing classifies what the
 * call did; the judge reads that from the call against each rule's words. A call longer than 300
 * characters is cut, and `cut` says so, since the judge must not read its missing end as kept.
 */
export function turnCallText(
  reading: KnowledgeDeliveryReading,
  toolName: string,
  input: unknown,
): { text: string; cut: boolean } {
  const { text } = reading.turnCall(toolName, input);
  return text.length <= TURN_ACTION_CHARACTERS
    ? { text, cut: false }
    : { text: `${text.slice(0, TURN_ACTION_CHARACTERS - 1)}…`, cut: true };
}

/**
 * Where in the transcript the evidence's words are (ADR-0854), never shown to the judge: where the
 * lines read start, and where each message, action, and record starts, in bytes, by its position in
 * the evidence. A message the transcript does not hold yet, the last one a provider reported, has
 * null: it was written after every line read.
 */
export interface TurnEvidencePlaces {
  from: number;
  messages: (number | null)[];
  actions: (number | null)[];
  records: number[];
}

/** A turn's evidence, with where its words are when it was read from the transcript. */
export type TurnJudgmentEvidence = OwnerRuleTurnEvidence & { places: TurnEvidencePlaces | null };

/**
 * The judgment's evidence of one turn. With `lines` and a reading that has `turnMessages`, every
 * message and action of the turn; otherwise the last message alone. The last message the provider
 * reported is added when the transcript does not yet end with it. Messages are never cut. One the
 * provider retold is counted, not shown: a break found in it would not be the agent's.
 */
export function turnJudgmentEvidence(input: {
  reading: KnowledgeDeliveryReading | null;
  transcript: TurnTranscript | null;
  lastMessage: string | null;
  executionRoot: string;
  openWork: OwnerRuleTurnEvidence["openWork"];
  /** The work records the agent wrote in the turn, with their places (`turnWrittenRecords`). */
  records: readonly TurnWrittenRecord[];
}): TurnJudgmentEvidence {
  const last = input.lastMessage?.trim() ? input.lastMessage : null;
  const turnMessages = input.reading?.turnMessages;
  if (turnMessages === undefined || input.transcript === null)
    return {
      basis: "last_message",
      messages: last === null ? [] : [last],
      messagesRetold: 0,
      actions: [],
      actionsCut: [],
      actionsNotShown: 0,
      earlierTurnNotRead: false,
      records: [],
      openWork: input.openWork,
      places: null,
    };
  const { starts } = input.transcript;
  const messages: string[] = [];
  const actions: string[] = [];
  const places: TurnEvidencePlaces = {
    from: starts[0] ?? input.transcript.end,
    messages: [],
    actions: [],
    records: input.records.map(({ at }) => at),
  };
  const actionsCut: number[] = [];
  let characters = 0;
  let actionsNotShown = 0;
  let messagesRetold = 0;
  for (const entry of turnMessages.call(input.reading, input.transcript.lines)) {
    if (entry.kind === "text") {
      if (entry.retold === true) {
        messagesRetold += 1;
        continue;
      }
      messages.push(entry.text);
      places.messages.push(starts[entry.line] ?? null);
      continue;
    }
    const { text, cut } = turnCallText(input.reading!, entry.toolName, entry.input);
    if (actionsNotShown > 0 || characters + text.length > TURN_ACTIONS_CHARACTERS) {
      actionsNotShown += 1;
      continue;
    }
    characters += text.length;
    if (cut) actionsCut.push(actions.length);
    actions.push(text);
    places.actions.push(starts[entry.line] ?? null);
  }
  if (last !== null && messages.at(-1)?.trim() !== last.trim()) {
    messages.push(last);
    places.messages.push(null);
  }
  return {
    basis: "turn",
    messages,
    messagesRetold,
    actions,
    actionsCut,
    actionsNotShown,
    earlierTurnNotRead: input.transcript.earlierNotRead,
    records: input.records.map(({ title, doneWhen }) => ({ title, doneWhen })),
    openWork: input.openWork,
    places,
  };
}

/** What a turn's tool calls select the narrower rules by (ADR-0738, "Against which rules"). */
export interface TurnJudgmentScope {
  /**
   * The turn made a call that is not a file tool's. Such a call may run any action and write any
   * path, so every narrower rule is selected and the judge, not a classifier of programs, reads
   * from the call whether the rule applied (ADR-0808).
   */
  everyRule: boolean;
  /** Each file tool's write, by repository-relative path. Reads select no rule here. */
  triggers: KnowledgeDeliveryTrigger[];
}

export function turnJudgmentScope(input: {
  reading: KnowledgeDeliveryReading | null;
  transcript: Pick<TurnTranscript, "lines"> | null;
  executionRoot: string;
}): TurnJudgmentScope {
  const turnMessages = input.reading?.turnMessages;
  const scope: TurnJudgmentScope = { everyRule: false, triggers: [] };
  if (turnMessages === undefined || input.transcript === null) return scope;
  for (const entry of turnMessages.call(input.reading, input.transcript.lines)) {
    if (entry.kind !== "tool") continue;
    if (!input.reading!.turnCall(entry.toolName, entry.input).filesOnly) {
      scope.everyRule = true;
      continue;
    }
    for (const call of input.reading!.toolCalls(entry.toolName, entry.input, input.executionRoot)) {
      if (call.kind === "write")
        scope.triggers.push({
          kind: "write",
          paths: call.paths
            .map((path) => relative(input.executionRoot, path))
            .filter((path) => path !== "" && !path.startsWith("..") && !isAbsolute(path)),
        });
    }
  }
  return scope;
}
