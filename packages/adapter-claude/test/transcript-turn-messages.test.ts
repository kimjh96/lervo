import { describe, expect, it } from "vitest";

import { describeKnowledgeTurnMessagesContract } from "../../adapter-contract/test/knowledge-turn-messages.contract.js";
import { claudeKnowledge } from "../src/knowledge-reading.js";
import {
  claudeTurnMessages,
  claudeTurnPrompt,
  claudeTurnPromptText,
} from "../src/transcript-turn-messages.js";

const line = (value: unknown) => JSON.stringify(value);
const assistant = (id: string, block: unknown, extra: Record<string, unknown> = {}) =>
  line({
    type: "assistant",
    isSidechain: false,
    message: { id, model: "claude-opus-5-5", content: [block] },
    ...extra,
  });

/** One turn as Claude Code records it: each content block of a message on its own line. */
const recorded = [
  line({ type: "user", message: { content: "Fix the build" } }),
  assistant("msg_1", { type: "thinking", thinking: "plan" }),
  assistant("msg_1", { type: "text", text: "빌드를 확인해요." }),
  assistant("msg_1", {
    type: "tool_use",
    id: "t1",
    name: "Bash",
    input: { command: "pnpm build" },
  }),
  line({
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "SECRET OUTPUT" }] },
  }),
  line({ type: "attachment", attachment: { type: "hook_additional_context", content: "rules" } }),
  assistant("msg_2", { type: "text", text: "빌드가 통과했어요." }),
];

/** Claude Code stamps every line; these are a second apart. */
const timed = recorded.map((text, at) =>
  line({
    ...JSON.parse(text),
    timestamp: new Date(Date.UTC(2026, 11, 22, 3, 15, at)).toISOString(),
  }),
);

describeKnowledgeTurnMessagesContract("claude", claudeKnowledge, {
  lines: timed,
  firstMessage: "빌드를 확인해요.",
  toolName: "Bash",
  lastMessage: "빌드가 통과했어요.",
  toolOutput: "SECRET OUTPUT",
});

/** The same turn when the words before the call come as a `thinking` block the line calls an update. */
const UPDATES = { thinkingDisplay: "updates" };
describeKnowledgeTurnMessagesContract("claude, words handed on as updates", claudeKnowledge, {
  lines: [
    assistant("msg_1", { type: "thinking", thinking: "" }, UPDATES),
    assistant("msg_1", { type: "thinking", thinking: "빌드를 확인해요." }, UPDATES),
    ...timed.slice(3).map((text) => line({ ...JSON.parse(text), ...UPDATES })),
  ].map((text, at) =>
    line({
      ...JSON.parse(text),
      timestamp: new Date(Date.UTC(2026, 11, 29, 3, 15, at)).toISOString(),
    }),
  ),
  firstMessage: "빌드를 확인해요.",
  toolName: "Bash",
  lastMessage: "빌드가 통과했어요.",
  toolOutput: "SECRET OUTPUT",
});

describe("Claude Code turn messages (ADR-0738)", () => {
  it("takes a thinking block for words only when its line calls it an update", () => {
    const thinking = { type: "thinking", thinking: "words" };
    const read = (extra: Record<string, unknown>) =>
      claudeTurnMessages([assistant("msg_1", thinking, extra)]);
    expect(read(UPDATES)).toEqual([{ kind: "text", text: "words", line: 0, retold: true }]);
    expect(read({})).toEqual([]);
    expect(read({ thinkingDisplay: "summarized" })).toEqual([]);
    expect(read({ ...UPDATES, isSidechain: true })).toEqual([]);
  });

  it("never joins words Claude Code retold to the text the agent wrote in the same message", () => {
    expect(
      claudeTurnMessages([
        assistant("msg_1", { type: "text", text: "빌드를 확인해요." }, UPDATES),
        assistant("msg_1", { type: "thinking", thinking: "빌드를 확인합니다." }, UPDATES),
        assistant("msg_1", { type: "text", text: "통과했어요." }, UPDATES),
      ]),
    ).toEqual([
      { kind: "text", text: "빌드를 확인해요.\n\n통과했어요.", line: 0 },
      { kind: "text", text: "빌드를 확인합니다.", line: 1, retold: true },
    ]);
  });

  it("joins the text blocks of one message on its first line and keeps each call's input", () => {
    expect(
      claudeTurnMessages([
        assistant("msg_1", { type: "text", text: "First." }),
        assistant("msg_1", { type: "tool_use", name: "Read", input: { file_path: "/r/a.ts" } }),
        assistant("msg_1", { type: "text", text: "Second." }),
      ]),
    ).toEqual([
      { kind: "text", text: "First.\n\nSecond.", line: 0 },
      { kind: "tool", toolName: "Read", input: { file_path: "/r/a.ts" }, line: 1 },
    ]);
  });

  it("leaves out subagents, API error notices, and messages Claude Code made itself", () => {
    expect(
      claudeTurnMessages([
        assistant("msg_a", { type: "text", text: "a subagent" }, { isSidechain: true }),
        assistant("msg_b", { type: "text", text: "API Error: 500" }, { isApiErrorMessage: true }),
        line({
          type: "assistant",
          message: { id: "msg_c", model: "<synthetic>", content: [{ type: "text", text: "x" }] },
        }),
        assistant("msg_d", { type: "text", text: "   " }),
      ]),
    ).toEqual([]);
  });

  describe("the prompt that starts a turn", () => {
    // As Claude Code 2.1.330 recorded them in a session on 2026-12-07: a prompt, the hook feedback
    // of a held Stop and a tool result with the prompt's `promptId`, and a compaction summary.
    const prompt = {
      type: "user",
      uuid: "u-1",
      promptId: "p-1",
      turnPromptId: "p-1",
      promptSource: "sdk",
      message: {
        content: [{ type: "text", text: "[Lervo room] From Yuna: @Noel 확인해 주세요." }],
      },
    };

    it("names a prompt by its turnPromptId, then promptId, then uuid", () => {
      expect(claudeTurnPrompt(line(prompt))).toBe("p-1");
      expect(claudeTurnPrompt(line({ ...prompt, turnPromptId: undefined, promptId: "p-2" }))).toBe(
        "p-2",
      );
      expect(
        claudeTurnPrompt(
          line({ type: "user", uuid: "u-3", message: { content: "Fix the build" } }),
        ),
      ).toBe("u-3");
    });

    it("reads a prompt's text, its blocks on lines of their own and its images left out", () => {
      const content = [
        { type: "text", text: "확인해 주세요." },
        { type: "image", source: { data: "AAAA" } },
        { type: "text", text: "급해요." },
      ];
      expect(claudeTurnPromptText(line({ ...prompt, message: { content } }))).toBe(
        "확인해 주세요.\n급해요.",
      );
      expect(claudeTurnPromptText(line({ ...prompt, message: { content: "Fix it" } }))).toBe(
        "Fix it",
      );
    });

    it("names no prompt for a tool result, hook feedback, summary, subagent, or other line", () => {
      for (const other of [
        {
          type: "user",
          promptId: "p-1",
          message: { content: [{ type: "tool_result", content: "x" }] },
        },
        { ...prompt, isMeta: true, message: { content: "Stop hook feedback:\nEnglish." } },
        { ...prompt, turnPromptId: "p-9", isCompactSummary: true, message: { content: "Summary" } },
        { ...prompt, isSidechain: true },
        { ...prompt, message: { content: "   " } },
        { ...prompt, turnPromptId: "", promptId: "", uuid: "" },
        { type: "assistant", promptId: "p-1", message: { content: "user" } },
      ]) {
        expect(claudeTurnPrompt(line(other))).toBeNull();
        expect(claudeTurnPromptText(line(other))).toBeNull();
      }
      expect(claudeTurnPrompt('{"type":"user"')).toBeNull();
      expect(claudeTurnPrompt('"user"')).toBeNull();
      expect(claudeKnowledge.turnPrompt).toBe(claudeTurnPrompt);
      expect(claudeKnowledge.turnPromptText).toBe(claudeTurnPromptText);
    });
  });
});
