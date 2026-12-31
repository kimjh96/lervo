import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  ClaudeHostedStreamDecoder,
  claudeTranscriptPath,
  readClaudeTranscript,
  resumeClaudeTranscript,
} from "../src/index.js";
import { ClaudeTranscriptDecoder } from "../src/hosted-transcript.js";

// What Claude Code 2.1.358 records and prints when the model speaks before a tool call, reduced to
// the fields the decoders read (2026-12-28): the words are a `thinking` block of a line whose
// thinking display is `updates`, and the model's own thinking is an empty one.
const AT = "2026-12-28T23:37:43.794Z";
const ANSWER = "네, 보고 있어요. 압축이 막 끝나서 이어서 확인해요.";
const call = { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "git status" } };

const streamed = (event: object) => ({
  type: "stream_event",
  event,
  parent_tool_use_id: null,
  thinking_display: "updates",
});
const printed = (block: object, display?: string) => ({
  type: "assistant",
  message: { content: [block], stop_reason: null },
  parent_tool_use_id: null,
  ...(display === undefined ? {} : { thinking_display: display }),
});
const thinking = (words: string) => ({ type: "thinking", thinking: words, signature: "s" });
const result = {
  type: "user",
  message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "clean" }] },
  parent_tool_use_id: null,
};

function live(lines: readonly object[]) {
  const decoder = new ClaudeHostedStreamDecoder(() => 7);
  return decoder.output(
    new TextEncoder().encode(lines.map((line) => `${JSON.stringify(line)}\n`).join("")),
  );
}

const recorded = (block: object, display?: string) => ({
  type: "assistant",
  timestamp: AT,
  message: { content: [block], stop_reason: "tool_use" },
  ...(display === undefined ? {} : { thinkingDisplay: display }),
});

function read(lines: readonly object[]) {
  const decoder = new ClaudeTranscriptDecoder();
  return [...lines.flatMap((line) => decoder.line(JSON.stringify(line))), ...decoder.end()].map(
    (item) => item.content,
  );
}

const turn = [
  streamed({ type: "message_start" }),
  streamed({ type: "content_block_start", index: 0, content_block: thinking("") }),
  printed(thinking(""), "updates"),
  streamed({ type: "content_block_stop", index: 0 }),
  streamed({ type: "content_block_start", index: 1, content_block: thinking("") }),
  streamed({
    type: "content_block_delta",
    index: 1,
    delta: { type: "thinking_delta", thinking: ANSWER },
  }),
  { ...printed(thinking(`${ANSWER}\n\n`), "updates"), narration_block_indexes: [0] },
  streamed({ type: "content_block_stop", index: 1 }),
  printed(call),
  result,
];

describe("what Claude Code's agent says before a tool call", () => {
  it("shows once in the live conversation, before the call it leads to", () => {
    const items = live(turn).filter((event) => event.kind !== "status");
    expect(items).toMatchObject([
      { kind: "item", content: { kind: "agent_message", text: ANSWER }, createdAtMs: 7 },
      { kind: "item", content: { kind: "tool_activity", name: "Bash" } },
    ]);
  });

  it("shows when the decoder joined the turn after the words began", () => {
    const decoder = new ClaudeHostedStreamDecoder(() => 7);
    decoder.resumeTurn();
    const line = `${JSON.stringify(printed(thinking(ANSWER), "updates"))}\n`;
    expect(decoder.output(new TextEncoder().encode(line))).toMatchObject([
      { kind: "item", content: { kind: "agent_message", text: ANSWER } },
    ]);
  });

  it("answers, in the rebuilt conversation, a message taken in after a compaction", () => {
    const items = read([
      { type: "system", subtype: "compact_boundary", timestamp: AT, compactMetadata: {} },
      { type: "user", timestamp: AT, isCompactSummary: true, message: { content: "Summary" } },
      {
        type: "attachment",
        timestamp: AT,
        attachment: { type: "queued_command", commandMode: "prompt", prompt: "뭐하냐?" },
      },
      recorded(thinking(""), "updates"),
      recorded(thinking(`${ANSWER}\n\n`), "updates"),
      recorded(call),
    ]);
    expect(items).toMatchObject([
      { kind: "lervo_notice", code: "context_compacted" },
      { kind: "user_message", text: "뭐하냐?" },
      { kind: "agent_message", text: ANSWER },
    ]);
  });

  it("shows in a conversation that a release which dropped it had read, by a whole read", async () => {
    const configuration = await mkdtemp(join(tmpdir(), "lervo-claude-spoken-"));
    try {
      const session = { sessionId: "9d2f7a10-5c1e-4b0a-8f35-6e1b7c2d4a90", workingDirectory: "/w" };
      const environment = { CLAUDE_CONFIG_DIR: configuration };
      const path = claudeTranscriptPath(session, environment);
      await mkdir(dirname(path), { recursive: true });
      const said = { type: "user", timestamp: AT, message: { role: "user", content: "뭐하냐?" } };
      const lines = [said, recorded(thinking(ANSWER), "updates"), recorded(call), said];
      await writeFile(path, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
      const shown: string[] = [];
      let mark = "";
      for await (const item of readClaudeTranscript(session, environment)) {
        shown.push("text" in item.content ? item.content.text : item.content.kind);
        mark = item.resumeAfter ?? mark;
      }
      expect(shown).toEqual(["뭐하냐?", ANSWER, "뭐하냐?"]);
      const [, ...place] = JSON.parse(Buffer.from(mark, "base64url").toString("utf8"));
      const of = (version: number) =>
        Buffer.from(JSON.stringify([version, ...place])).toString("base64url");
      const resume = (after: string) => resumeClaudeTranscript({ ...session, after }, environment);
      expect(await resume(mark)).not.toBeNull();
      // Releases up to 0.109.0 made marks of version 2 and dropped these words before them.
      expect(await resume(of(2))).toBeNull();
    } finally {
      await rm(configuration, { recursive: true, force: true });
    }
  });

  it("is told apart from the agent's own words, live and in the transcript (pli_59f549ee)", () => {
    const own = { type: "text", text: "끝났어요." };
    const decoder = new ClaudeHostedStreamDecoder(() => 7);
    const lines = [printed(thinking(`${ANSWER}\n\n`), "updates"), printed(own)];
    decoder.output(
      new TextEncoder().encode(lines.map((line) => `${JSON.stringify(line)}\n`).join("")),
    );
    expect(decoder.takeRetold()).toEqual([ANSWER]);
    expect(decoder.takeRetold()).toEqual([]);
    const transcript = new ClaudeTranscriptDecoder();
    const items = [recorded(thinking(ANSWER), "updates"), recorded(own)].flatMap((line) =>
      transcript.line(JSON.stringify(line)),
    );
    expect(items.map(({ retold }) => retold)).toEqual([true, undefined]);
  });

  it("keeps the model's thinking out, whole or summarized", () => {
    for (const display of [undefined, "summarized", "omitted", "full"]) {
      expect(live([printed(thinking("Let me think."), display)])).toEqual([]);
      expect(read([recorded(thinking("Let me think."), display)])).toEqual([]);
    }
    expect(live([printed(thinking("  \n"), "updates")])).toEqual([]);
    expect(read([recorded(thinking("  \n"), "updates")])).toEqual([]);
  });
});
