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
    // Only a whole read marks where to resume; which items each read gives is what counts here.
    for await (const { resumeAfter: _resumeAfter, ...item } of readClaudeTranscript(
      from,
      environment,
    ))
      items.push(item);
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

  it("keeps what was written after the time and before a line written with an earlier time", async () => {
    const compacted = { ...session, sessionId: "9a3e6b1d-4c2f-4f7a-8e05-6d1b2c3a4f5e" };
    const sinceMs = START_MS + 2_900 * STEP_MS;
    const tenHoursEarlier = new Date(sinceMs - 10 * 3_600_000).toISOString();
    const summary = JSON.stringify({
      type: "user",
      isCompactSummary: true,
      timestamp: tenHoursEarlier,
      message: { role: "user", content: `This session is being continued ${PADDING}` },
    });
    // Claude Code writes some attachments with an earlier time too, up to 12 in a row.
    const attachments = Array.from({ length: 12 }, (_, index) =>
      JSON.stringify({
        type: "attachment",
        timestamp: new Date(sinceMs - 10 * 3_600_000 + index * 1_000).toISOString(),
        attachment: { type: "queued_command", prompt: PADDING },
      }),
    );
    const body = Array.from({ length: TURNS }, (_, index) => line(index));
    body.splice(2_950, 0, summary, ...attachments);
    const path = claudeTranscriptPath(compacted, environment);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, `${body.join("\n")}\n`);

    const readCompacted = async (from: typeof compacted & { sinceMs?: number }) => {
      const items: HostedTranscriptItem[] = [];
      // Only a whole read marks where to resume; which items each read gives is what counts here.
      for await (const { resumeAfter: _resumeAfter, ...item } of readClaudeTranscript(
        from,
        environment,
      ))
        items.push(item);
      return items;
    };
    const after = (list: HostedTranscriptItem[]) =>
      list.filter(({ createdAtMs }) => createdAtMs >= sinceMs);
    const items = await readCompacted({ ...compacted, sinceMs });
    const written = after(await readCompacted(compacted));
    // The agent's messages between the time and the summary are among them.
    expect(
      written.filter(({ createdAtMs }) => createdAtMs < START_MS + 2_950 * STEP_MS),
    ).toHaveLength(50);
    expect(after(items)).toEqual(written);
    expect(items.length).toBeLessThan(TURNS / 5);
  });

  it("keeps what was said after the time when a queued command written later is dated minutes before it", async () => {
    const queued = { ...session, sessionId: "3c7d2e9f-1b4a-4e6c-9d8f-0a5b7c2e4f61" };
    const sinceMs = START_MS + 2_900 * STEP_MS;
    // A command queued during a turn carries the time it was queued, not the time it was written.
    const command = JSON.stringify({
      type: "attachment",
      timestamp: new Date(sinceMs - 5 * 60_000).toISOString(),
      attachment: { type: "queued_command", prompt: PADDING },
    });
    const body = Array.from({ length: TURNS }, (_, index) => line(index));
    body.splice(2_910, 0, command);
    const path = claudeTranscriptPath(queued, environment);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, `${body.join("\n")}\n`);

    const readQueued = async (from: typeof queued & { sinceMs?: number }) => {
      const items: HostedTranscriptItem[] = [];
      // As in read(): only the whole read marks where to resume.
      for await (const { resumeAfter: _resumeAfter, ...item } of readClaudeTranscript(
        from,
        environment,
      ))
        items.push(item);
      return items;
    };
    const after = (list: HostedTranscriptItem[]) =>
      list.filter(({ createdAtMs }) => createdAtMs >= sinceMs);
    const items = await readQueued({ ...queued, sinceMs });
    const said = after(await readQueued(queued));
    // The ten messages said between the time and the queued command are among them.
    expect(said.filter(({ createdAtMs }) => createdAtMs < START_MS + 2_910 * STEP_MS)).toHaveLength(
      10,
    );
    expect(after(items)).toEqual(said);
    expect(items.length).toBeLessThan(TURNS / 5);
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
