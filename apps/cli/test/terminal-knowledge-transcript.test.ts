// ADR-0900: what an observer reads of a transcript, from one byte on: whole lines, each with its
// place, however long the stretch, and never a line still being written.
import { appendFile, chmod, mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { expect, it } from "vitest";

import { readTranscriptContexts } from "../src/terminal-knowledge-transcript.js";

/** A reading that takes each line starting with `+` as context, as an adapter takes its records. */
const contextsOf = (lines: readonly string[]) =>
  lines.filter((line) => line.startsWith("+")).map((line) => line.slice(1));
const read = (path: string, start = 0) => readTranscriptContexts(path, start, contextsOf);
const file = async (content: string) => {
  const path = resolve(await mkdtemp(resolve(tmpdir(), "lervo-transcript-")), "session.jsonl");
  await writeFile(path, content);
  return path;
};

it("gives each context the byte its line starts at, from the start on", async () => {
  // Bytes, not characters: the first line's text is longer in UTF-8.
  const path = await file("+규칙\nother\n+b\n");
  expect(await read(path)).toEqual({
    end: 17,
    contexts: [
      { at: 0, text: "규칙" },
      { at: 14, text: "b" },
    ],
  });
  expect(await read(path, 8)).toMatchObject({ contexts: [{ at: 14, text: "b" }] });
  expect(await read(path, 17)).toEqual({ end: 17, contexts: [] });
  // A transcript replaced by a shorter one holds nothing after the start.
  expect(await read(path, 99)).toEqual({ end: 99, contexts: [] });
});

it("leaves a line still being written to the next read", async () => {
  const path = await file("+a\n+hal");
  expect(await read(path)).toEqual({ end: 3, contexts: [{ at: 0, text: "a" }] });
  await appendFile(path, "f\n");
  expect(await read(path, 3)).toEqual({ end: 9, contexts: [{ at: 3, text: "half" }] });
});

it("reads on past 16 MiB, through a line that crosses the bound", async () => {
  const mebibyte = 1024 * 1024;
  const filler = `${"x".repeat(16 * mebibyte - 5)}\n`;
  // The crossing line's multi-byte text is split by the bound as well.
  const crossing = `+${"가".repeat(10)}\n`;
  const path = await file(`${filler}${crossing}+last\n`);
  const at = Buffer.byteLength(filler);
  expect(await read(path)).toEqual({
    end: at + Buffer.byteLength(crossing) + 6,
    contexts: [
      { at, text: "가".repeat(10) },
      { at: at + Buffer.byteLength(crossing), text: "last" },
    ],
  });
});

it("tells a missing transcript from one that does not read", async () => {
  const path = await file("+a\n");
  expect(await read(`${path}.absent`)).toBeNull();
  await symlink(path, `${path}.link`);
  await expect(read(`${path}.link`)).rejects.toMatchObject({ code: "ELOOP" });
  await mkdir(`${path}.folder`);
  await expect(read(`${path}.folder`)).rejects.toThrow("not a file");
  await chmod(path, 0o000);
  await expect(read(path)).rejects.toMatchObject({ code: "EACCES" });
});
