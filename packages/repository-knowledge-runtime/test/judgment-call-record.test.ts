// ADR-0875: what a day's judgment call file keeps and how it reads: a call nothing ended, lines
// that do not read, a day with no file, and the files past their retention.
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { ownerRuleTurnCheckRequest } from "@lervo/repository-knowledge";

import {
  JUDGMENT_CALLS_DIRECTORY,
  readJudgmentCalls,
  recordJudgmentCallEnd,
  recordJudgmentCallStart,
  type JudgmentCallStart,
} from "../src/judgment-call-record.js";
import { keepAppendFiles, withKeptAppendFiles } from "../src/kept-append-file.js";
import { recordedJudgmentAsk } from "../src/judgment-call-recording.js";
import type { OwnerRuleTurnCallAnswer } from "../src/owner-rule-turn-judge.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function newRoot(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-judgment-calls-"));
  roots.push(root);
  return root;
}

const day = "2026-12-22";
const start = (id: string, extra: Partial<JudgmentCallStart> = {}): JudgmentCallStart => ({
  id,
  at: `${day}T10:00:00.000Z`,
  source: "line_check",
  stage: "judge",
  provider: "claude",
  model: "haiku",
  sessionDigest: "sha256:session",
  turnKey: null,
  wordsEnd: 120,
  ...extra,
});
const tokens = { inputTokens: 900, cachedInputTokens: 400, outputTokens: 30 };
/** What a provider reports of a call; the record keeps only `tokens` of it. */
const usage = { ...tokens, reasoningOutputTokens: 10, totalTokens: 930, contextWindow: 200_000 };
const file = (root: string, name = `${day}.jsonl`) => resolve(root, JUDGMENT_CALLS_DIRECTORY, name);

describe("a day's judgment call record", () => {
  it("keeps a call with its end, and a call nothing ended as one with no end", async () => {
    const root = await newRoot();
    // The two lines of a call may land in either order.
    await recordJudgmentCallEnd(root, start("a"), { status: "answered", tokens });
    await recordJudgmentCallStart(root, start("a"));
    await recordJudgmentCallStart(root, start("b"));
    expect(await readJudgmentCalls(root, day)).toEqual({
      status: "read",
      skipped: 0,
      calls: [
        { ...start("a"), end: { status: "answered", tokens } },
        { ...start("b"), end: null },
      ],
    });
    expect((await stat(file(root))).mode & 0o777).toBe(0o600);
  });

  it("keeps every line of calls that a process with an open log makes at once", async () => {
    const root = await newRoot();
    const keeper = keepAppendFiles();
    const held = vi.spyOn(keeper, "hold");
    const ids = Array.from({ length: 50 }, (_, index) => `call-${index}`);
    await withKeptAppendFiles(keeper, () =>
      Promise.all(
        ids.map(async (id) => {
          await recordJudgmentCallStart(root, start(id));
          await recordJudgmentCallEnd(root, start(id), { status: "answered", tokens });
        }),
      ),
    );
    keeper.close();
    expect(held).toHaveBeenCalledTimes(2 * ids.length);
    expect(new Set(held.mock.results.map(({ value }) => value as unknown)).size).toBe(1);
    const read = await readJudgmentCalls(root, day);
    expect(read).toMatchObject({ status: "read", skipped: 0 });
    const calls = read.status === "read" ? read.calls : [];
    expect(calls.map(({ id }) => id).sort()).toEqual([...ids].sort());
    expect(calls.every(({ end }) => end?.status === "answered")).toBe(true);
  });

  it("puts an end after midnight in the file its call started in", async () => {
    const root = await newRoot();
    const late = start("a", { at: `${day}T23:59:59.900Z` });
    await recordJudgmentCallStart(root, late);
    await recordJudgmentCallEnd(root, late, { status: "timeout", tokens: null });
    expect(await readdir(resolve(root, JUDGMENT_CALLS_DIRECTORY))).toEqual([`${day}.jsonl`]);
  });

  it("counts lines that do not read, and an end without its start, as skipped", async () => {
    const root = await newRoot();
    await recordJudgmentCallStart(root, start("a"));
    await recordJudgmentCallEnd(root, start("gone"), { status: "answered", tokens });
    await appendFile(file(root), '{"kind":"start"\n{"kind":"start","id":"c"}\n');
    expect(await readJudgmentCalls(root, day)).toMatchObject({
      status: "read",
      calls: [{ id: "a", end: null }],
      skipped: 3,
    });
  });

  it("tells a day with no file from one it cannot read", async () => {
    const root = await newRoot();
    expect(await readJudgmentCalls(root, day)).toEqual({ status: "absent" });
    await mkdir(file(root), { recursive: true });
    expect(await readJudgmentCalls(root, day)).toEqual({
      status: "unreadable",
      reason: "not_a_file",
    });
  });

  it("removes the files past the retention when a day's first call is recorded, and no other", async () => {
    const root = await newRoot();
    await mkdir(resolve(root, JUDGMENT_CALLS_DIRECTORY), { recursive: true });
    for (const name of ["2026-12-13.jsonl", "2026-12-14.jsonl", "notes.txt"])
      await writeFile(file(root, name), "");
    await recordJudgmentCallStart(root, start("a"));
    expect((await readdir(resolve(root, JUDGMENT_CALLS_DIRECTORY))).sort()).toEqual([
      "2026-12-14.jsonl",
      `${day}.jsonl`,
      "notes.txt",
    ]);
  });
});

describe("an ask that records its calls", () => {
  const { id: _id, at: _at, stage: _stage, ...call } = start("unused");
  const recorded = (root: string, answer: OwnerRuleTurnCallAnswer) =>
    recordedJudgmentAsk({
      root,
      ask: async () => answer,
      call,
      now: () => new Date(`${day}T10:00:00.000Z`),
    })({ stage: "check", systemPrompt: "", request: {} } as never);

  it.each<[string, OwnerRuleTurnCallAnswer, object]>([
    ["its tokens", { status: "answered", value: 1, usage }, { status: "answered", tokens }],
    [
      "no tokens when the provider reported none",
      { status: "answered", value: 1, usage: null },
      { status: "answered", tokens: null },
    ],
    ["a timeout", { status: "failed", reason: "timeout" }, { status: "timeout", tokens: null }],
    ["a failure", { status: "failed", reason: "call_failed" }, { status: "failed", tokens: null }],
    [
      "a call that was never made",
      { status: "failed", reason: "timeout", notCalled: true },
      { status: "not_called", tokens: null },
    ],
  ])("answers as the ask does and records %s", async (_name, answer, end) => {
    const root = await newRoot();
    expect(await recorded(root, answer)).toBe(answer);
    expect(await readJudgmentCalls(root, day)).toMatchObject({
      calls: [{ ...call, stage: "check", end }],
    });
  });

  it.each([
    ["the strong model for a call that asks for it", "strong", "big", "big"],
    ["the caller's model when no strong one is named", "strong", undefined, call.model],
    ["the caller's model for any other call", undefined, "big", call.model],
  ] as const)("records %s", async (_name, tier, strongModel, model) => {
    const root = await newRoot();
    await recordedJudgmentAsk({
      root,
      ask: async () => ({ status: "answered", value: 1, usage }),
      call,
      strongModel,
      now: () => new Date(`${day}T10:00:00.000Z`),
    })({
      stage: "check",
      ...(tier === undefined ? {} : { tier }),
      systemPrompt: "",
      request: ownerRuleTurnCheckRequest({
        rule: { ruleId: "rule_a", text: "Korean." },
        kind: "message",
        text: "Now.",
      }),
    });
    expect(await readJudgmentCalls(root, day)).toMatchObject({ calls: [{ model }] });
  });

  it("keeps the answer when the record cannot be written", async () => {
    const root = await newRoot();
    await writeFile(resolve(root, ".lervo"), "a file where the state directory belongs");
    const answer: OwnerRuleTurnCallAnswer = { status: "answered", value: 1, usage };
    expect(await recorded(root, answer)).toBe(answer);
    expect(await readFile(resolve(root, ".lervo"), "utf8")).toContain("a file where");
  });
});
