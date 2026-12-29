// ADR-0827: every hook path that has nothing to say prints nothing, so Claude Code keeps no
// empty hook result for it. Each case below reaches one such path directly.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import { describe, expect, it, vi } from "vitest";

import type { ParsedPreToolUseInput } from "../src/terminal-hook-contract.js";
import type { TerminalStageObservationPort } from "../src/terminal-stage-observation.js";
import type { CliIo } from "../src/types.js";

vi.mock("../src/terminal-every-reply-rules.js", async (actual) => ({
  ...(await actual<typeof import("../src/terminal-every-reply-rules.js")>()),
  everyReplyEndingAt: vi.fn(async () => null),
}));

const { answerEveryReplyHook } = await import("../src/terminal-every-reply-hook.js");
const { answerKnowledgeHook } = await import("../src/terminal-knowledge-hooks.js");
const { answerRulePart } = await import("../src/terminal-rule-part-hook.js");
const { answerWithoutTurn } = await import("../src/terminal-turnless-hook.js");
const { answerPreToolUse, claimReading, unverifiedClaimAnswer } =
  await import("../src/write-claims.js");

/** A provider Lervo has no reading for, as a session of an unknown provider would name. */
const unread = "unread" as TerminalIntegrationProvider;

const preToolUse: ParsedPreToolUseInput = {
  event: "PreToolUse",
  providerSessionId: "session-1",
  toolName: "Write",
  toolInput: { file_path: "/nonexistent-lervo/a.txt", content: "a" },
  toolUseId: "tool-1",
  workingDirectory: "/nonexistent-lervo",
};

function capture(): { io: CliIo; printed: string[] } {
  const printed: string[] = [];
  const io = {
    cwd: "/nonexistent-lervo",
    stdout: (text: string) => printed.push(text),
    stderr: () => undefined,
  } as unknown as CliIo;
  return { io, printed };
}

describe("hook paths with no answer", () => {
  it("the every-reply hook prints nothing when no rules end the answer", async () => {
    const { io, printed } = capture();
    await answerEveryReplyHook(preToolUse, "claude", io);
    expect(printed).toEqual([""]);
  });

  it("the every-reply hook prints nothing for a provider without a reading", async () => {
    const { io, printed } = capture();
    await answerEveryReplyHook(preToolUse, unread, io);
    expect(printed).toEqual([""]);
  });

  it("the knowledge hook prints nothing for a provider without a reading", async () => {
    const { io, printed } = capture();
    await answerKnowledgeHook(preToolUse, unread, io);
    expect(printed.join("")).toBe("");
  });

  it("a later rule part prints nothing when its rules could not be read", async () => {
    const { io, printed } = capture();
    await answerRulePart(io, "claude", { providerSessionId: "session-1", source: "startup" }, 2);
    expect(printed).toEqual([""]);
  });

  it("a rule part prints nothing for a provider without a reading", async () => {
    const { io, printed } = capture();
    await answerRulePart(io, unread, { providerSessionId: "session-1", source: "startup" }, 1);
    expect(printed).toEqual([""]);
  });

  it.each([
    ["observe", "PreToolUse"],
    ["claim", "PostToolUse"],
  ] as const)("the retired %s handler prints nothing for %s", async (handler, event) => {
    const { io, printed } = capture();
    const exitCode = await answerWithoutTurn(
      { handler, rulePart: null, provider: "claude", input: { ...preToolUse, event } as never },
      io,
      {} as TerminalStageObservationPort,
      0,
    );
    expect(exitCode).toBe(0);
    expect(printed).toEqual([""]);
  });

  it("a claim prints nothing for a provider whose sessions claim nothing", async () => {
    const writing = vi.fn();
    const answer = await answerPreToolUse({
      hook: preToolUse,
      answering: claimReading("codex"),
      fallbackDirectory: "/nonexistent-lervo",
      writing,
      claim: vi.fn() as never,
    });
    expect(answer).toBe("");
    expect(writing).not.toHaveBeenCalled();
  });

  it("an unverified claim prints nothing for a provider whose sessions claim nothing", () => {
    expect(unverifiedClaimAnswer("codex", "lease_unreadable")).toBe("");
  });
});
