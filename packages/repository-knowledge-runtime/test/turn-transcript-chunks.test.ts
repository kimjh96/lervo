// ADR-0852, section 5: a turn's whole stretch of the transcript, read forward in bounded chunks.
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  readTurnTranscriptChunks,
  TURN_LINE_BYTES,
  TURN_STRETCH_BYTES,
  TURN_TRANSCRIPT_CHUNK_BYTES,
} from "../src/turn-transcript-chunks.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function transcript(content: string | Buffer) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-chunks-"));
  roots.push(root);
  const path = resolve(root, "session.jsonl");
  await writeFile(path, content);
  return { root, path };
}

async function read(path: string, start: number, end: number) {
  const visits: (readonly string[])[] = [];
  const stretch = await readTurnTranscriptChunks(path, start, end, (lines) => visits.push(lines));
  return { stretch, visits, lines: visits.flat() };
}

describe("a turn's transcript read in chunks", () => {
  it("gives every whole line in order, a line cut by a chunk joined again", async () => {
    // Lines of different lengths so that chunk ends fall inside lines, one of them over a chunk.
    const lines = Array.from(
      { length: 300 },
      (_, index) => `{"line":${index},"text":"${"é".repeat((index * 7919) % 20000)}"}`,
    );
    lines.push(`{"long":"${"x".repeat(TURN_TRANSCRIPT_CHUNK_BYTES + 3)}"}`, '{"last":true}');
    const content = `${lines.join("\n")}\n`;
    const { path } = await transcript(content);
    const size = Buffer.byteLength(content);
    const { stretch, visits, lines: given } = await read(path, 0, size);
    expect(stretch).toEqual({ end: size, whole: true });
    // The file ends with a newline, so its last line is empty, as a split of the whole file gives.
    expect(given).toEqual(content.split("\n"));
    expect(visits.length).toBeGreaterThan(Math.floor(size / TURN_TRANSCRIPT_CHUNK_BYTES));
  });

  it("reads from the turn's start to its end and nothing around them", async () => {
    const before = '{"before":true}\n';
    const turn = '{"a":1}\n{"b":2}\n';
    const { path } = await transcript(`${before}${turn}{"after":true}\n`);
    const start = Buffer.byteLength(before);
    const end = start + Buffer.byteLength(turn);
    const { stretch, lines } = await read(path, start, end);
    expect(stretch).toEqual({ end, whole: true });
    expect(lines).toEqual(['{"a":1}', '{"b":2}', ""]);
  });

  it("ends at the transcript's size when the turn's end lies past it", async () => {
    const { path } = await transcript('{"a":1}\n{"b":2');
    const { stretch, lines } = await read(path, 0, 1000);
    expect(stretch).toEqual({ end: 14, whole: true });
    expect(lines).toEqual(['{"a":1}', '{"b":2']);
  });

  it("passes over a line longer than the bound, keeps the lines after it, and is not whole", async () => {
    const content = `{"a":1}\n${"x".repeat(TURN_LINE_BYTES + 1)}\n{"b":2}\n`;
    const { path } = await transcript(content);
    const { stretch, lines } = await read(path, 0, Buffer.byteLength(content));
    expect(stretch?.whole).toBe(false);
    expect(lines).toEqual(['{"a":1}', '{"b":2}', ""]);
  });

  it("reads only the last part of a stretch longer than the bound, from its first whole line", async () => {
    const head = '{"first":true}\n';
    // Lines of one chunk each fill the rest, so the cut falls inside one of them.
    const filler = `${"x".repeat(TURN_TRANSCRIPT_CHUNK_BYTES - 1)}\n`;
    const fillers = Math.ceil(TURN_STRETCH_BYTES / filler.length) + 1;
    const content = `${head}${filler.repeat(fillers)}{"last":true}\n`;
    const { path } = await transcript(content);
    const { stretch, lines } = await read(path, 0, Buffer.byteLength(content));
    expect(stretch).toEqual({ end: Buffer.byteLength(content), whole: false });
    expect(lines[0]).toBe(filler.slice(0, -1));
    expect(lines.slice(-2)).toEqual(['{"last":true}', ""]);
    expect(lines.length).toBeLessThan(fillers + 2);
  });

  it("reads nothing it cannot read safely", async () => {
    const { root, path } = await transcript('{"a":1}\n');
    const link = resolve(root, "link.jsonl");
    await symlink(path, link);
    const directory = resolve(root, "directory");
    await mkdir(directory);
    const visited: string[] = [];
    const visit = (lines: readonly string[]) => visited.push(...lines);
    expect(await readTurnTranscriptChunks("session.jsonl", 0, 8, visit)).toBeNull();
    expect(await readTurnTranscriptChunks(link, 0, 8, visit)).toBeNull();
    expect(await readTurnTranscriptChunks(directory, 0, 8, visit)).toBeNull();
    expect(await readTurnTranscriptChunks(resolve(root, "gone.jsonl"), 0, 8, visit)).toBeNull();
    expect(await readTurnTranscriptChunks(path, 9, 20, visit)).toBeNull();
    expect(visited).toEqual([]);
  });
});
