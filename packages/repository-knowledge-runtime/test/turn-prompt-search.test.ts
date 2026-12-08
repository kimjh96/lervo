import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { findTurnPrompt, TURN_PROMPT_SEARCH_BYTES } from "../src/owner-rule-turn-evidence.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** A line `P:<id>` is a prompt; every other line is not. */
const prompt = (line: string) => (line.startsWith("P:") ? line.slice(2) : null);

async function transcript(lines: string[]): Promise<{ path: string; text: string }> {
  const root = await mkdtemp(join(tmpdir(), "lervo-turn-prompt-"));
  roots.push(root);
  const path = join(root, "session.jsonl");
  const text = `${lines.join("\n")}\n`;
  await writeFile(path, text);
  return { path, text };
}

const offsetOf = (text: string, line: string) =>
  Buffer.byteLength(text.slice(0, text.indexOf(`${line}\n`)));

describe("findTurnPrompt", () => {
  it("finds the last prompt before the end, by its byte offset", async () => {
    const { path, text } = await transcript(["P:first", "답했어요.", "P:second", "확인했어요."]);
    expect(await findTurnPrompt(path, Buffer.byteLength(text), prompt)).toEqual({
      id: "second",
      offset: offsetOf(text, "P:second"),
    });
    // A Stop of the earlier turn ends before the later prompt.
    expect(await findTurnPrompt(path, offsetOf(text, "P:second"), prompt)).toEqual({
      id: "first",
      offset: 0,
    });
  });

  it("reads lines whole across the chunks it reads", async () => {
    const long = "가".repeat(700_000);
    const lines = ["P:early", long, `P:${"x".repeat(1_500_000)}`, long, long];
    const { path, text } = await transcript(lines);
    expect(await findTurnPrompt(path, Buffer.byteLength(text), prompt)).toEqual({
      id: "x".repeat(1_500_000),
      offset: offsetOf(text, lines[2]!),
    });
    // A line cut by the end is not whole, so a prompt in it is not read.
    expect(await findTurnPrompt(path, offsetOf(text, lines[2]!) + 10, prompt)).toEqual({
      id: "early",
      offset: 0,
    });
  });

  it("finds nothing past the search bound or without a prompt", async () => {
    const filler = "a".repeat(1023);
    const lines = [
      "P:far",
      ...Array.from({ length: TURN_PROMPT_SEARCH_BYTES / 1024 }, () => filler),
    ];
    const { path, text } = await transcript(lines);
    expect(await findTurnPrompt(path, Buffer.byteLength(text), prompt)).toBeNull();
    // From an end the bound reaches the file's start from, the prompt's line is read whole.
    expect(await findTurnPrompt(path, TURN_PROMPT_SEARCH_BYTES, prompt)).toEqual({
      id: "far",
      offset: 0,
    });
    const none = await transcript(["답했어요.", ""]);
    expect(await findTurnPrompt(none.path, Buffer.byteLength(none.text), prompt)).toBeNull();
    // A newline at the file's first byte ends the search there, not back at the chunk's end.
    const blank = await transcript(["", "답했어요."]);
    expect(await findTurnPrompt(blank.path, Buffer.byteLength(blank.text), prompt)).toBeNull();
    // A prompt still being written has no newline yet, so it is no whole line.
    const unended = await transcript(["답했어요.", "P:writing"]);
    expect(
      await findTurnPrompt(unended.path, Buffer.byteLength(unended.text) - 1, prompt),
    ).toBeNull();
    const only = await transcript(["P:writing"]);
    expect(await findTurnPrompt(only.path, Buffer.byteLength(only.text) - 1, prompt)).toBeNull();
  });

  it("reads no relative path, link, or missing file", async () => {
    const { path, text } = await transcript(["P:first"]);
    const link = `${path}.link`;
    await symlink(path, link);
    const end = Buffer.byteLength(text);
    expect(await findTurnPrompt("session.jsonl", end, prompt)).toBeNull();
    expect(await findTurnPrompt(link, end, prompt)).toBeNull();
    expect(await findTurnPrompt(`${path}.missing`, end, prompt)).toBeNull();
  });
});
