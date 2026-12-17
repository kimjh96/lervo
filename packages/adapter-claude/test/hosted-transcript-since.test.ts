import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HostedTranscriptItem } from "@lervo/adapter-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { claudeTranscriptPath, readClaudeTranscript } from "../src/index.js";

const session = {
  sessionId: "5d1f0c2a-7e43-4b8e-9a51-2f6d8c0b7e19",
  workingDirectory: "/Users/me/lervo-wt/since",
};
const START_MS = Date.parse("2026-12-17T00:00:00.000Z");
const STEP_MS = 10_000;
const TURNS = 3_000;
// Lines of about 300 bytes, so the transcript spans several of the reader's backward steps.
const PADDING = "가".repeat(80);

function line(index: number): string {
  const timestamp = new Date(START_MS + index * STEP_MS).toISOString();
  return JSON.stringify(
    index % 2 === 0
      ? { type: "user", timestamp, message: { role: "user", content: `${index} ${PADDING}` } }
      : {
          type: "assistant",
          timestamp,
          message: { content: [{ type: "text", text: `${index} ${PADDING}` }] },
        },
  );
}

describe("reading a Claude transcript since a time", () => {
  let configuration: string;
  let environment: NodeJS.ProcessEnv;
  let everything: HostedTranscriptItem[];

  async function read(sinceMs?: number): Promise<HostedTranscriptItem[]> {
    const items: HostedTranscriptItem[] = [];
    const from = sinceMs === undefined ? session : { ...session, sinceMs };
    for await (const item of readClaudeTranscript(from, environment)) items.push(item);
    return items;
  }

  beforeAll(async () => {
    configuration = await mkdtemp(join(tmpdir(), "lervo-claude-since-"));
    environment = { CLAUDE_CONFIG_DIR: configuration };
    const path = claudeTranscriptPath(session, environment);
    await mkdir(join(path, ".."), { recursive: true });
    const body = Array.from({ length: TURNS }, (_, index) => line(index));
    await writeFile(path, `${body.join("\n")}\n`);
    everything = await read();
  });

  afterAll(async () => {
    await rm(configuration, { recursive: true, force: true });
  });

  it("gives every item from the time on and leaves out what came well before it", async () => {
    expect(everything).toHaveLength(TURNS);
    const sinceMs = START_MS + 2_500 * STEP_MS;
    const items = await read(sinceMs);
    const after = (list: HostedTranscriptItem[]) =>
      list.filter(({ createdAtMs }) => createdAtMs >= sinceMs);
    expect(after(items)).toEqual(after(everything));
    // Only the minute of leeway and the line it starts on come before the time.
    expect(Math.min(...items.map(({ createdAtMs }) => createdAtMs))).toBe(
      sinceMs - 60_000 - STEP_MS,
    );
    expect(items.length).toBeLessThan(TURNS / 5);
  });

  it("reads it all when the time comes before the transcript", async () => {
    expect(await read(START_MS - 3_600_000)).toEqual(everything);
  });

  it("reads only the last line when the time comes after the transcript", async () => {
    const items = await read(START_MS + TURNS * STEP_MS + 3_600_000);
    expect(items).toEqual(everything.slice(-1));
  });

  it("reads nothing when Claude Code kept no transcript", async () => {
    const items: HostedTranscriptItem[] = [];
    for await (const item of readClaudeTranscript(
      { ...session, sessionId: "00000000-0000-4000-8000-000000000000", sinceMs: START_MS },
      environment,
    ))
      items.push(item);
    expect(items).toEqual([]);
  });
});
