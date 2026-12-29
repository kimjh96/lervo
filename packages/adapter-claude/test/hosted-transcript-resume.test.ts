import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HostedTranscriptItem } from "@lervo/adapter-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  claudeTranscriptPath,
  createClaudeHostedSessionAdapter,
  readClaudeTranscript,
  resumeClaudeTranscript,
} from "../src/index.js";
import { MAX_LINE_BYTES } from "../src/hosted-transcript-lines.js";
import { decodeMark, MAX_MARK_CALLS } from "../src/hosted-transcript-mark.js";

/** Bytes the reader's file handles have read, so a test can bound what a resume reads. */
const reads = vi.hoisted(() => ({ bytes: 0 }));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  const open: typeof actual.open = async (...opening) => {
    const handle = await actual.open(...opening);
    const read = handle.read.bind(handle) as (...args: unknown[]) => ReturnType<typeof handle.read>;
    handle.read = (async (...args: unknown[]) => {
      const done = await read(...args);
      reads.bytes += done.bytesRead;
      return done;
    }) as typeof handle.read;
    return handle;
  };
  return { ...actual, open };
});

/** What each hash took in, so a test can say which lines a read hashed. */
const hashed = vi.hoisted(() => ({ inputs: [] as string[] }));
vi.mock("node:crypto", async (original) => {
  const actual = await original<typeof import("node:crypto")>();
  const createHash = ((...creating: Parameters<typeof actual.createHash>) => {
    const hash = actual.createHash(...creating);
    const update = hash.update.bind(hash) as (data: Buffer) => typeof hash;
    hash.update = ((data: Buffer) => {
      hashed.inputs.push(Buffer.from(data).toString("utf8"));
      return update(data);
    }) as typeof hash.update;
    return hash;
  }) as typeof actual.createHash;
  return { ...actual, createHash };
});

const session = { sessionId: "3f0c3c1e-5d0c-4d43-9a43-0f1d2e3c4b5a", workingDirectory: "/w/app" };
const at = (second: number) => `2026-12-17T09:00:${String(second).padStart(2, "0")}.000Z`;

const said = (second: number, text: string) => ({
  type: "user",
  timestamp: at(second),
  message: { role: "user", content: text },
});
const answer = (second: number, text: string, calls: readonly string[] = [], stop?: string) => ({
  type: "assistant",
  timestamp: at(second),
  message: {
    ...(stop === undefined ? {} : { stop_reason: stop }),
    content: [
      { type: "text", text },
      ...calls.map((id) => ({ type: "tool_use", id, name: "Bash", input: { command: id } })),
    ],
  },
});
/** A line of an answer of several text blocks; each block is a message of its own. */
const parts = (second: number, texts: readonly string[], stop: string) => ({
  type: "assistant",
  timestamp: at(second),
  message: { stop_reason: stop, content: texts.map((text) => ({ type: "text", text })) },
});
const result = (second: number, id: string) => ({
  type: "user",
  timestamp: at(second),
  message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] },
});
/** A message the person sent while a turn ran, which Claude Code writes only as a queued command. */
const queued = (second: number, prompt: string) => ({
  type: "attachment",
  timestamp: at(second),
  attachment: { type: "queued_command", commandMode: "prompt", prompt },
});
const stopped = (second: number) => ({
  type: "system",
  subtype: "stop_hook_summary",
  timestamp: at(second),
  hookErrors: [],
});

/** A session whose call `t1` is made before a mark and answered after it. */
const transcript = [
  said(1, "Check the build."),
  answer(2, "Running it.", ["t1"]),
  said(3, "Also the tests."),
  result(4, "t1"),
  answer(5, "Both pass.", [], "end_turn"),
  stopped(6),
  said(7, "Thanks."),
];

let configuration: string;
let environment: NodeJS.ProcessEnv;
let path: string;

beforeEach(async () => {
  configuration = await mkdtemp(join(tmpdir(), "lervo-claude-resume-"));
  environment = { CLAUDE_CONFIG_DIR: configuration };
  path = claudeTranscriptPath(session, environment);
  await mkdir(join(path, ".."), { recursive: true });
});

afterEach(async () => {
  await rm(configuration, { recursive: true, force: true });
});

const written = (lines: readonly object[], end = "\n") =>
  lines.map((line) => JSON.stringify(line)).join("\n") + end;

async function all(items: AsyncIterable<HostedTranscriptItem>): Promise<HostedTranscriptItem[]> {
  const read: HostedTranscriptItem[] = [];
  for await (const item of items) read.push(item);
  return read;
}

/** A mark's fields, and a mark made of fields. */
const fields = (mark: string) =>
  JSON.parse(Buffer.from(mark, "base64url").toString("utf8")) as [
    number,
    number,
    number,
    string,
    unknown[],
  ];
const markOf = (value: readonly unknown[]) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

const unmarked = (items: readonly HostedTranscriptItem[]) =>
  items.map(({ resumeAfter: _resumeAfter, ...item }) => item);

describe("a Claude transcript read that resumes after a mark (ADR-0824)", () => {
  it("resumes after each mark with what a whole read gives after it", async () => {
    await writeFile(path, written(transcript));
    const whole = await all(readClaudeTranscript(session, environment));
    const marked = whole.flatMap((item, index) =>
      item.resumeAfter === undefined ? [] : [{ index, after: item.resumeAfter }],
    );
    // The message held until its turn's end is known is marked once the end is read.
    expect(marked.map(({ index }) => index)).toEqual([0, 1, 2, 3, 4, 5]);
    for (const { index, after } of marked) {
      const rest = await resumeClaudeTranscript({ ...session, after }, environment);
      expect(rest).not.toBeNull();
      expect(unmarked(await all(rest!))).toEqual(unmarked(whole.slice(index + 1)));
    }
    // The call made before the second mark shows with its result after it.
    expect(whole[3]?.content).toMatchObject({ kind: "tool_activity", name: "Bash" });
    expect(whole[4]).toMatchObject({ endsTurn: true });
  });

  it("reads a message queued during a turn after each mark as a whole read does", async () => {
    const lines = [...transcript.slice(0, 3), queued(3, "Skip the lint."), ...transcript.slice(3)];
    await writeFile(path, written(lines));
    const whole = await all(readClaudeTranscript(session, environment));
    const said = whole.findIndex(
      ({ content }) => content.kind === "user_message" && content.text === "Skip the lint.",
    );
    expect(said).toBeGreaterThan(0);
    const marked = whole.flatMap((item, index) =>
      item.resumeAfter === undefined ? [] : [{ index, after: item.resumeAfter }],
    );
    // A read resumed just before the queued message gives it, and one just after it does not.
    expect(marked.map(({ index }) => index)).toEqual(expect.arrayContaining([said - 1, said]));
    for (const { index, after } of marked) {
      const rest = await resumeClaudeTranscript({ ...session, after }, environment);
      expect(rest).not.toBeNull();
      expect(unmarked(await all(rest!))).toEqual(unmarked(whole.slice(index + 1)));
    }
  });

  it("marks no line whose last message waits to learn whether it ended the turn", async () => {
    const lines = [
      said(1, "Check the build."),
      parts(2, ["First part.", "Last part."], "end_turn"),
      stopped(3),
      said(4, "Thanks."),
    ];
    await writeFile(path, written(lines));
    const whole = await all(readClaudeTranscript(session, environment));
    // "First part." leaves as its line is read, while "Last part." waits for the next line.
    expect(whole.map((item) => item.resumeAfter !== undefined)).toEqual([true, false, true, true]);
    expect(whole[2]).toMatchObject({ endsTurn: true });
    for (const [index, { resumeAfter }] of whole.entries()) {
      if (resumeAfter === undefined) continue;
      const rest = await resumeClaudeTranscript({ ...session, after: resumeAfter }, environment);
      expect(unmarked(await all(rest!))).toEqual(unmarked(whole.slice(index + 1)));
    }
  });

  it("reads what was appended after a mark, and only that", async () => {
    await writeFile(path, written(transcript.slice(0, 3)));
    const first = await all(readClaudeTranscript(session, environment));
    const after = first.at(-1)?.resumeAfter;
    expect(after).toBeDefined();
    await appendFile(path, written(transcript.slice(3)));
    const rest = await all(
      (await resumeClaudeTranscript({ ...session, after: after! }, environment))!,
    );
    expect(rest.map(({ content }) => content.kind)).toEqual([
      "tool_activity",
      "agent_message",
      "user_message",
    ]);
  });

  it("marks no line still being written, and no read from a time", async () => {
    await writeFile(path, written(transcript.slice(0, 2), ""));
    const partial = await all(readClaudeTranscript(session, environment));
    expect(partial.map((item) => item.resumeAfter !== undefined)).toEqual([true, false]);
    await writeFile(path, written(transcript));
    const since = await all(readClaudeTranscript({ ...session, sinceMs: 0 }, environment));
    expect(since.some((item) => item.resumeAfter !== undefined)).toBe(false);
  });

  it("keeps byte places across carriage returns and characters of several bytes", async () => {
    const lines = [said(1, "한국어 — ✓"), answer(2, "네."), said(3, "다음")];
    await writeFile(path, lines.map((line) => JSON.stringify(line)).join("\r\n") + "\r\n");
    const whole = await all(readClaudeTranscript(session, environment));
    const rest = await resumeClaudeTranscript(
      { ...session, after: whole[0]!.resumeAfter! },
      environment,
    );
    expect(unmarked(await all(rest!))).toEqual(unmarked(whole.slice(1)));
  });

  it("finds a mark lost when the transcript was replaced, cut, or is gone", async () => {
    await writeFile(path, written(transcript));
    const whole = await all(readClaudeTranscript(session, environment));
    const second = whole[1]!.resumeAfter!;
    const third = whole[2]!.resumeAfter!;
    const resume = (after: string) => resumeClaudeTranscript({ ...session, after }, environment);
    expect(await resume("not a mark")).toBeNull();
    // The line the third mark resumes after holds, but the call it carries is no longer made.
    const moved = answer(2, "Running it.", ["t9"]);
    await writeFile(path, written([transcript[0]!, moved, ...transcript.slice(2)]));
    expect(await resume(third)).toBeNull();
    expect(await resume(second)).toBeNull();
    // The call's line holds where the mark says, but makes no call of the ID the mark names.
    await writeFile(path, written(transcript));
    const [version, start, length, check, calls] = fields(third);
    const [[callStart, callLength, callCheck]] = calls as [[number, number, string, string]];
    const renamed = markOf([
      version,
      start,
      length,
      check,
      [[callStart, callLength, callCheck, "t9"]],
    ]);
    expect(await resume(markOf([version, start, length, check, calls]))).not.toBeNull();
    expect(await resume(renamed)).toBeNull();
    await writeFile(path, written([said(1, "Another start."), ...transcript.slice(1)]));
    expect(await resume(whole[0]!.resumeAfter!)).toBeNull();
    // A line of the same length still ends where the mark says; only its check tells it apart.
    await writeFile(path, written([said(1, "Check the BUILD."), ...transcript.slice(1)]));
    expect(await resume(whole[0]!.resumeAfter!)).toBeNull();
    // The line ends where the mark says and its check holds, but no newline ends it any more.
    await writeFile(path, written(transcript));
    const [, first, firstLength] = fields(whole[0]!.resumeAfter!);
    const bytes = await readFile(path);
    bytes[first + firstLength - 1] = 0x20;
    await writeFile(path, bytes);
    expect(await resume(whole[0]!.resumeAfter!)).toBeNull();
    await writeFile(path, written(transcript));
    await truncate(path, 10);
    expect(await resume(second)).toBeNull();
    await rm(path);
    expect(await resume(second)).toBeNull();
  });

  it("takes no mark another version of this reader made", async () => {
    await writeFile(path, written(transcript));
    const whole = await all(readClaudeTranscript(session, environment));
    const [, ...rest] = fields(whole[0]!.resumeAfter!);
    const resume = (after: string) => resumeClaudeTranscript({ ...session, after }, environment);
    expect(await resume(markOf([3, ...rest]))).not.toBeNull();
    // Version 1 carried no check of its calls' lines, and version 2 stands after dropped words.
    expect(await resume(markOf([1, ...rest]))).toBeNull();
    expect(await resume(markOf([2, ...rest]))).toBeNull();
    expect(await resume(markOf([4, ...rest]))).toBeNull();
  });

  it("takes no mark naming a line longer than the reader holds, without reading it", async () => {
    await writeFile(path, written(transcript));
    const whole = await all(readClaudeTranscript(session, environment));
    const [, start, , check] = fields(whole[0]!.resumeAfter!);
    const longest = MAX_LINE_BYTES + 1;
    const line = (length: number) => markOf([3, start, length, check, []]);
    const call = (length: number) => markOf([3, start, 10, check, [[0, length, check, "t1"]]]);
    for (const mark of [line, call]) {
      expect(decodeMark(mark(longest))).not.toBeNull();
      for (const length of [0, longest + 1, 2 ** 32, 2 ** 40])
        expect(decodeMark(mark(length)), `${length}`).toBeNull();
    }
    // A length a read could not hold, let alone take in one call, finds the mark lost.
    for (const length of [2 ** 32, 2 ** 40]) {
      expect(
        await resumeClaudeTranscript({ ...session, after: line(length) }, environment),
      ).toBeNull();
      expect(
        await resumeClaudeTranscript({ ...session, after: call(length) }, environment),
      ).toBeNull();
    }
  });

  it("finds a mark lost after reading no more than the checked ends of its lines when one no longer holds", async () => {
    // A mark whose lines keep their ends but name an earlier start is not bounded so: only a whole
    // read of those lines finds it lost, at the cost of the longest right mark (ADR-0824).
    // The check's 4,096 bytes and the newline after them (`CHECK_BYTES` in hosted-transcript-mark.ts)
    // for the marked line and each of the 16 call lines a mark carries at most (`MAX_MARK_CALLS`).
    const budget = (1 + MAX_MARK_CALLS) * (4096 + 1);
    const longest = MAX_LINE_BYTES + 1;
    // A right mark, with the calls it carries named again on lines as long as a mark can name, past
    // the transcript's end, so only what a read asks for is filled.
    await writeFile(path, written(transcript));
    const whole = await all(readClaudeTranscript(session, environment));
    const [version, start, length, check, [[, , callCheck]]] = fields(whole[1]!.resumeAfter!) as [
      number,
      number,
      number,
      string,
      [[number, number, string, string]],
    ];
    const end = (await readFile(path)).length;
    await truncate(path, end + MAX_MARK_CALLS * longest);
    const far = Array.from({ length: MAX_MARK_CALLS }, (_, index) => [
      end + index * longest,
      longest,
      callCheck,
      `t${index}`,
    ]);
    // The marked line holds and only the call lines are wrong (Orin, #1756), or the marked line is
    // wrong too.
    for (const wrong of [
      markOf([version, start, length, check, far]),
      markOf([version, start, length, "not its check", far]),
    ]) {
      reads.bytes = 0;
      expect(await resumeClaudeTranscript({ ...session, after: wrong }, environment)).toBeNull();
      expect(reads.bytes).toBeGreaterThan(0);
      expect(reads.bytes).toBeLessThanOrEqual(budget);
    }
    // A right mark on lines longer than the check still resumes, reading them whole only after.
    const long = [
      said(1, "x".repeat(3 * 4096)),
      answer(2, "y".repeat(3 * 4096), ["t1"]),
      said(3, "Next."),
      result(4, "t1"),
    ];
    await writeFile(path, written(long));
    const marked = await all(readClaudeTranscript(session, environment));
    reads.bytes = 0;
    const resumed = await resumeClaudeTranscript(
      { ...session, after: marked[1]!.resumeAfter! },
      environment,
    );
    expect(reads.bytes).toBeLessThanOrEqual(
      2 * (4096 + 1) + Buffer.byteLength(JSON.stringify(long[1])) + 1,
    );
    expect(unmarked(await all(resumed!))).toEqual(unmarked(marked.slice(2)));
  });

  it("hashes only lines a mark names, each once, in a whole read", async () => {
    // Lines that give no item and make no call, as most of a long session's lines are.
    const quiet = (second: number) => ({ type: "progress", timestamp: at(second), data: "q" });
    const lines = [
      quiet(1),
      said(2, "Check the build."),
      quiet(3),
      answer(4, "Running it.", ["t1"]),
      quiet(5),
      result(6, "t1"),
      quiet(7),
    ];
    await writeFile(path, written(lines));
    hashed.inputs = [];
    const items = await all(readClaudeTranscript(session, environment));
    const times = (line: object) =>
      hashed.inputs.filter((input) => input === JSON.stringify(line)).length;
    expect(items.some((item) => item.resumeAfter !== undefined)).toBe(true);
    for (const line of lines.filter(({ type }) => type === "progress")) expect(times(line)).toBe(0);
    // The call's line is named by the mark of its own message and of each line after it.
    expect(times(lines[3]!)).toBe(1);
    hashed.inputs = [];
    await all(readClaudeTranscript({ ...session, sinceMs: 0 }, environment));
    expect(hashed.inputs).toEqual([]);
  });

  it("sets no mark where more calls wait than a mark carries", async () => {
    const calls = Array.from({ length: 17 }, (_, index) => `c${index}`);
    await writeFile(path, written([answer(1, "Many.", calls), said(2, "Go on.")]));
    const whole = await all(readClaudeTranscript(session, environment));
    expect(whole.map((item) => item.resumeAfter !== undefined)).toEqual([false, false]);
  });

  it("holds no file for a read never asked for an item, or left after one", async () => {
    await writeFile(path, written(transcript));
    const whole = await all(readClaudeTranscript(session, environment));
    // The process's open files; Node fails the process when it collects a file handle still open.
    const open = async () => (await readdir("/dev/fd")).length;
    const before = await open();
    for (const { resumeAfter } of whole.filter(({ resumeAfter }) => resumeAfter !== undefined))
      expect(
        await resumeClaudeTranscript({ ...session, after: resumeAfter! }, environment),
      ).not.toBeNull();
    readClaudeTranscript(session, environment);
    expect(await open()).toBe(before);
    const left = readClaudeTranscript(session, environment);
    await left.next();
    await left.return(undefined);
    const resumed = await resumeClaudeTranscript(
      { ...session, after: whole[0]!.resumeAfter! },
      environment,
    );
    const leftResumed = resumed![Symbol.asyncIterator]();
    await leftResumed.next();
    await leftResumed.return?.();
    expect(await open()).toBe(before);
  });

  it("is the adapter's transcript resumer", async () => {
    await writeFile(path, written(transcript.slice(0, 1)));
    const adapter = createClaudeHostedSessionAdapter();
    expect(typeof adapter.resumeTranscript).toBe("function");
    expect(await adapter.resumeTranscript({ ...session, after: "x" })).toBeNull();
  });
});
