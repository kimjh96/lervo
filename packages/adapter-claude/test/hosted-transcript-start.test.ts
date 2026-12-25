import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { transcriptStartSince } from "../src/hosted-transcript-start.js";
import { linesBackward, linesForward } from "../src/hosted-transcript-timed-lines.js";

// Every byte the code under test reads from a transcript, so a test can bound what a start costs.
const reads = vi.hoisted(() => ({ bytes: 0 }));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const read = handle.read.bind(handle) as (...rest: unknown[]) => Promise<unknown>;
      Object.assign(handle, {
        read: (buffer: Buffer, offset: number, length: number, position: number) => {
          reads.bytes += length;
          return read(buffer, offset, length, position);
        },
      });
      return handle;
    },
  };
});

const MAX_LINE_BYTES = 16 * 1024 * 1024;
const START_MS = Date.parse("2026-11-17T00:00:00.000Z");
const STEP_MS = 30_000;
const LINES = 40_000;
const PADDING = "lorem ipsum dolor sit amet ".repeat(6);

/** A deterministic sequence, so every run checks the same transcript. */
function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

function said(at: number, index: number): string {
  return JSON.stringify({
    type: index % 2 === 0 ? "user" : "assistant",
    timestamp: new Date(at).toISOString(),
    message: { role: "user", content: `${index} ${PADDING}` },
  });
}

/**
 * A month of lines 30 s apart, with runs of up to 12 lines written with a time minutes to ten hours
 * earlier, some lines with no time, and one longer than a line may be.
 */
function transcript(): string[] {
  const next = sequence(17);
  const lines: string[] = [];
  for (let index = 0; index < LINES; index += 1) {
    const at = START_MS + index * STEP_MS;
    lines.push(said(at, index));
    const roll = next();
    if (roll < 0.004) {
      const lag = (1 + Math.floor(next() * 600)) * 60_000;
      const run = 1 + Math.floor(next() * 12);
      for (let late = 0; late < run; late += 1) lines.push(said(at - lag + late * 1_000, index));
    } else if (roll < 0.006) lines.push(JSON.stringify({ type: "summary", summary: PADDING }));
  }
  lines.splice(LINES / 2, 0, said(START_MS + (LINES / 2) * STEP_MS, -1).padEnd(64 * 1024, " "));
  return lines;
}

/**
 * Lines 30 s apart where half are followed by a run of up to 12 lines written an hour earlier or
 * with no time, so an offset often falls in such a run.
 */
function crowded(lines: number): string[] {
  const next = sequence(23);
  const crowd: string[] = [];
  for (let index = 0; index < lines; index += 1) {
    const at = START_MS + index * STEP_MS;
    crowd.push(said(at, index));
    if (next() >= 0.5) continue;
    const run = 1 + Math.floor(next() * 12);
    const untimed = next() < 0.5;
    for (let late = 0; late < run; late += 1)
      crowd.push(
        untimed
          ? JSON.stringify({ type: "summary", summary: PADDING })
          : said(at - 3_600_000 + late * 1_000, index),
      );
  }
  return crowd;
}

/**
 * What finding a start may read at any depth: a few lines at each of a few dozen offsets and the
 * lines just before the start, so a read that goes back through what came since fails it.
 */
const START_READ_BYTES = 1024 * 1024;

/** Times from a tenth to nine tenths of the way through `lines` lines. */
const depths = (lines: number) =>
  Array.from(
    { length: 9 },
    (_, tenth) => START_MS + Math.floor((lines * (tenth + 1)) / 10) * STEP_MS,
  );

/** The scan before pli_30ee9f28: from the end back, with the same rule for a start. */
async function startFromTheEnd(path: string, sinceMs: number, maxLineBytes: number) {
  const handle = await open(path, "r");
  try {
    let candidate: { start: number; at: number } | null = null;
    let witnesses = 0;
    const size = (await handle.stat()).size;
    for await (const { start, at } of linesBackward(handle, size, maxLineBytes)) {
      if (at === null) continue;
      if (candidate !== null && at <= candidate.at + 60_000) {
        witnesses += 1;
        if (witnesses >= 64) return candidate.start;
        continue;
      }
      candidate = at < sinceMs - 60_000 ? { start, at } : null;
      witnesses = 0;
    }
    return 0;
  } finally {
    await handle.close();
  }
}

describe("where a transcript read from a time starts", () => {
  let directory: string;
  let path: string;
  let size: number;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "lervo-claude-start-"));
    path = join(directory, "transcript.jsonl");
    const body = `${transcript().join("\n")}\n`;
    size = Buffer.byteLength(body);
    await writeFile(path, body);
  });

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  beforeEach(() => {
    reads.bytes = 0;
  });

  it("starts where a scan from the end starts, at every time", async () => {
    const next = sequence(29);
    const times = [
      START_MS - 3_600_000,
      START_MS,
      START_MS + LINES * STEP_MS,
      START_MS + LINES * STEP_MS + 3_600_000,
      ...Array.from({ length: 20 }, () => START_MS + Math.floor(next() * LINES * STEP_MS)),
    ];
    for (const sinceMs of times)
      expect([sinceMs, await transcriptStartSince(path, sinceMs, MAX_LINE_BYTES)]).toEqual([
        sinceMs,
        await startFromTheEnd(path, sinceMs, MAX_LINE_BYTES),
      ]);
  });

  it("finds a start at any depth reading a bounded part of the transcript", async () => {
    expect(size).toBeGreaterThan(8 * START_READ_BYTES);
    for (const sinceMs of depths(LINES)) {
      reads.bytes = 0;
      expect(await transcriptStartSince(path, sinceMs, MAX_LINE_BYTES)).toBeGreaterThan(0);
      expect(reads.bytes, `since ${new Date(sinceMs).toISOString()}`).toBeLessThan(
        START_READ_BYTES,
      );
    }
  });

  it("finds a start an hour back reading little more than what came since", async () => {
    const sinceMs = START_MS + LINES * STEP_MS - 3_600_000;
    const start = await transcriptStartSince(path, sinceMs, MAX_LINE_BYTES);
    expect(start).toBeGreaterThan(size - 256 * 1024);
    // The offsets nearest the end come first, so a recent time costs none in the middle.
    const halved = reads.bytes;
    reads.bytes = 0;
    await startFromTheEnd(path, sinceMs, MAX_LINE_BYTES);
    expect(halved).toBeLessThan(1.5 * reads.bytes);
  });

  it("reads from the start when the time comes before the transcript, without reading it all", async () => {
    expect(await transcriptStartSince(path, START_MS - 86_400_000, MAX_LINE_BYTES)).toBe(0);
    expect(reads.bytes).toBeLessThan(START_READ_BYTES);
  });
});

describe("where a read starts in a transcript crowded with lines written earlier", () => {
  const LINES_CROWDED = 10_000;
  let directory: string;
  let path: string;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "lervo-claude-crowded-"));
    path = join(directory, "transcript.jsonl");
    await writeFile(path, `${crowded(LINES_CROWDED).join("\n")}\n`);
  });

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("starts where a scan from the end starts, reading a bounded part at any depth", async () => {
    for (const sinceMs of depths(LINES_CROWDED)) {
      reads.bytes = 0;
      const start = await transcriptStartSince(path, sinceMs, MAX_LINE_BYTES);
      const read = reads.bytes;
      expect([sinceMs, start]).toEqual([
        sinceMs,
        await startFromTheEnd(path, sinceMs, MAX_LINE_BYTES),
      ]);
      expect(read, `since ${new Date(sinceMs).toISOString()}`).toBeLessThan(START_READ_BYTES);
    }
  });
});

describe("a transcript's lines read forward from an offset", () => {
  let directory: string;
  let path: string;
  const first = said(START_MS, 0);
  const second = said(START_MS + STEP_MS, 1);
  // JSON allows the spaces after the value, so the line still says its time when it may be held.
  const long = `${said(START_MS + 2 * STEP_MS, 2)}${" ".repeat(400)}`;
  const unended = said(START_MS + 3 * STEP_MS, 3);

  async function forward(from: number, maxLineBytes = MAX_LINE_BYTES) {
    const handle = await open(path, "r");
    try {
      const lines: { start: number; at: number | null }[] = [];
      for await (const line of linesForward(handle, from, maxLineBytes)) lines.push(line);
      return lines;
    } finally {
      await handle.close();
    }
  }

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "lervo-claude-forward-"));
    path = join(directory, "transcript.jsonl");
    await writeFile(path, `${first}\n${second}\n${long}\n${unended}`);
  });

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const secondStart = () => first.length + 1;
  const longStart = () => secondStart() + second.length + 1;
  const unendedStart = () => longStart() + long.length + 1;

  it("gives every line from the first, and a line not yet ended with no time", async () => {
    expect(await forward(0)).toEqual([
      { start: 0, at: START_MS },
      { start: secondStart(), at: START_MS + STEP_MS },
      { start: longStart(), at: START_MS + 2 * STEP_MS },
      { start: unendedStart(), at: null },
    ]);
  });

  it("leaves out the line an offset falls inside, and keeps one the offset starts", async () => {
    expect((await forward(1)).map(({ start }) => start)).toEqual([
      secondStart(),
      longStart(),
      unendedStart(),
    ]);
    expect((await forward(secondStart())).map(({ start }) => start)).toEqual([
      secondStart(),
      longStart(),
      unendedStart(),
    ]);
  });

  it("gives a line longer than a line may be with no time", async () => {
    const lines = await forward(secondStart(), long.length - 1);
    expect(lines).toEqual([
      { start: secondStart(), at: START_MS + STEP_MS },
      { start: longStart(), at: null },
      { start: unendedStart(), at: null },
    ]);
  });
});
