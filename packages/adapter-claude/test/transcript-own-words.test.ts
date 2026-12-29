import { describe, expect, it } from "vitest";

import { claudeOwnWords } from "../src/transcript-own-words.js";

const line = (type: string, content: unknown, over: object = {}) =>
  JSON.stringify({ type, message: { role: type, content }, ...over });

describe("claudeOwnWords", () => {
  it("gives what the agent said and every text it passed to its tools, in order", () => {
    const input = { file: "a.ts", edits: [{ from: "x", to: "y", all: true }], none: null };
    expect(
      claudeOwnWords(
        line("assistant", [
          { type: "thinking", thinking: "private", signature: "s" },
          { type: "text", text: "said" },
          { type: "tool_use", id: "t", name: "Edit", input },
        ]),
      ),
    ).toEqual(["said", "a.ts", "x", "y"]);
  });

  it.each([
    ["a user's words", line("user", 'an "assistant" said')],
    ["a tool's result", line("user", [{ type: "tool_result", content: '"assistant"' }])],
    ["a subagent", line("assistant", [{ type: "text", text: "sub" }], { isSidechain: true })],
    ["content that is not blocks", line("assistant", "text")],
    ["blocks that are not objects", line("assistant", [null, 1])],
    ["a line cut in half", line("assistant", [{ type: "text", text: "said" }]).slice(0, 60)],
    ["no message", '{"type":"assistant"}'],
    ["no record", '["assistant"]'],
  ])("gives nothing for %s", (_name, text) => {
    expect(claudeOwnWords(text)).toEqual([]);
  });
});
