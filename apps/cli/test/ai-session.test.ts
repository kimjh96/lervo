import { execFileSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { AI_SESSION_SHELL_TEST, aiSession } from "../src/ai-session.js";

const inShell = (environment: NodeJS.ProcessEnv) =>
  execFileSync("/bin/sh", ["-c", `${AI_SESSION_SHELL_TEST} && echo ai || echo person`], {
    env: environment,
    encoding: "utf8",
  }).trim() === "ai";

describe("an AI's session", () => {
  it.each([
    [{ LERVO_AGENT_ID: "agt_1" }, true],
    [{ CLAUDE_CODE_SESSION_ID: "session-1" }, true],
    [{ CODEX_THREAD_ID: "thread-1" }, true],
    [{}, false],
    [{ LERVO_AGENT_ID: "", CLAUDE_CODE_SESSION_ID: "", CODEX_THREAD_ID: "" }, false],
    [{ TERM: "xterm" }, false],
  ])("is told the same way in TypeScript and in a hook: %j", (environment, expected) => {
    expect(aiSession(environment)).toBe(expected);
    expect(inShell(environment)).toBe(expected);
  });
});
