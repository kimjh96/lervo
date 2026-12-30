// ADR-1076: the pre-tool hook takes the pause the core offers a running turn, beside whatever else
// its answer says, and never for a refused call or a subagent's.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { providerSessionDigest } from "../src/hosted-session-events.js";
import type { ParsedPreToolUseInput } from "../src/terminal-hook-contract.js";
import { TERMINAL_HOOK_LIMITS } from "../src/terminal-hook-limits.js";
import { answerKnowledgeHook } from "../src/terminal-knowledge-hooks.js";
import { TurnPauseOffers } from "../src/turn-pause-offers.js";
import { repository } from "./knowledge-delivery-fixture.js";

const now = new Date("2026-12-29T01:00:00.000Z");

describe("the pre-tool hook at an offered pause", () => {
  let environment: NodeJS.ProcessEnv;
  let told: string[];
  beforeEach(() => {
    told = [];
    environment = {
      LERVO_USER_STATE_DIRECTORY: mkdtempSync(resolve(tmpdir(), "lervo-turn-pause-")),
      LERVO_TERMINAL_HOOK_RUNTIME: "/Users/me/.lervo/terminal-hooks/abc/runtime-v2.mjs",
    };
  });
  afterEach(() =>
    rmSync(environment.LERVO_USER_STATE_DIRECTORY!, { recursive: true, force: true }),
  );

  const offer = (provider: string) =>
    new TurnPauseOffers(environment).offer(providerSessionDigest(provider, "session-1"));

  async function answer(
    command: string,
    {
      provider = "claude" as "claude" | "codex",
      ...extra
    }: Partial<ParsedPreToolUseInput> & {
      provider?: "claude" | "codex";
    } = {},
  ) {
    const root = await repository();
    const printed: string[] = [];
    const input: ParsedPreToolUseInput = {
      event: "PreToolUse",
      providerSessionId: "session-1",
      toolName: "Bash",
      toolInput: { command },
      toolUseId: "toolu_1",
      workingDirectory: root,
      permissionMode: "bypassPermissions",
      ...extra,
    };
    const io = {
      cwd: root,
      stdout: (text: string) => printed.push(text),
      stderr: (text: string) => told.push(text),
    };
    // A spent budget, so the answer holds nothing but what the call itself decides.
    await answerKnowledgeHook(input, provider, io, now, environment, {
      ...TERMINAL_HOOK_LIMITS,
      knowledge: 0,
    });
    const text = printed.join("");
    return text === "" ? {} : (JSON.parse(text) as Record<string, unknown>);
  }

  it("ends the turn after the call, once", async () => {
    offer("claude");
    expect(await answer("ls")).toMatchObject({
      continue: false,
      stopReason: expect.stringContaining("Nobody asked you to stop"),
    });
    expect(await answer("ls")).not.toHaveProperty("continue");
  });

  it("keeps what the answer says besides", async () => {
    offer("claude");
    const given = await answer("pnpm test");
    expect(given).toMatchObject({ continue: false });
    expect(JSON.stringify(given.hookSpecificOutput)).toContain("updatedInput");
  });

  it("answers as it would without a pause it cannot take, and says so", async () => {
    // The directory of the pauses is a file.
    writeFileSync(resolve(environment.LERVO_USER_STATE_DIRECTORY!, "turn-pauses"), "");
    expect(await answer("ls")).not.toHaveProperty("continue");
    expect(told).toEqual([
      expect.stringMatching(/^turn_pause_failed \(ENOTDIR\): .+ tries again\.\n$/u),
    ]);
  });

  it("leaves the pause for a later call of the session's own", async () => {
    offer("claude");
    expect(await answer("ls", { subagentId: "agent-1" })).not.toHaveProperty("continue");
    expect(await answer("ls")).toMatchObject({ continue: false });
  });

  it("pauses no turn of a provider whose hook cannot", async () => {
    offer("codex");
    expect(await answer("ls", { provider: "codex" })).not.toHaveProperty("continue");
  });
});
