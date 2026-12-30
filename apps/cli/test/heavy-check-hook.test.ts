// ADR-0717: the knowledge pre-tool hook replaces a heavy shell command even when its knowledge work
// ran out of time, only in a permission mode where Claude Code runs the replaced shape, and leaves
// light commands and providers without a rewrite alone.
import { describe, expect, it } from "vitest";

import type { ParsedPreToolUseInput } from "../src/terminal-hook-contract.js";
import { parseTerminalHookIngress } from "../src/terminal-hook-input.js";
import { TERMINAL_HOOK_LIMITS } from "../src/terminal-hook-limits.js";
import { contextRoom } from "../src/heavy-check-hook.js";
import { answerKnowledgeHook } from "../src/terminal-knowledge-hooks.js";
import { repository } from "./knowledge-delivery-fixture.js";

/** The shell step that runs the original without a slot unless the slot step gave up or was stopped. */
const UNSLOTTED = `{ __lervo_slot=$?; if [ "$__lervo_slot" -ne 75 ] && [ "$__lervo_slot" -lt 128 ]; then printf '%s\\n' "Lervo could not take a host check slot (exit $__lervo_slot), so this command runs without a slot." >&2 || :; else (exit "$__lervo_slot"); fi; }`;

const now = new Date("2026-12-04T08:30:00.000Z");
const entry = "/Users/me/.lervo/terminal-hooks/abc/runtime-v2.mjs";
const environment = { LERVO_TERMINAL_HOOK_RUNTIME: entry };

async function answer(
  root: string,
  provider: "claude" | "codex",
  toolInput: Record<string, unknown>,
  /** Null for a hook input that names no mode. */
  permissionMode: string | null = "bypassPermissions",
  hookEnvironment: NodeJS.ProcessEnv = environment,
) {
  const input: ParsedPreToolUseInput = {
    event: "PreToolUse",
    providerSessionId: "session-1",
    toolName: "Bash",
    toolInput,
    toolUseId: "toolu_heavy",
    workingDirectory: root,
    ...(permissionMode === null ? {} : { permissionMode }),
  };
  const output: string[] = [];
  // A budget already spent: the knowledge deadline passes before its work starts.
  await answerKnowledgeHook(
    input,
    provider,
    { cwd: root, stdout: (line) => output.push(line) },
    now,
    hookEnvironment,
    { ...TERMINAL_HOOK_LIMITS, knowledge: 0 },
  );
  const text = output.join("");
  return text === ""
    ? null
    : (JSON.parse(text) as { hookSpecificOutput?: Record<string, unknown> });
}

describe("the knowledge hook's heavy check rewrite (ADR-0717)", () => {
  it("reads the session's permission mode from the hook input", () => {
    const parsed = parseTerminalHookIngress(
      JSON.stringify({
        hook_event_name: "PreToolUse",
        session_id: "session-1",
        tool_name: "Bash",
        tool_input: { command: "pnpm test" },
        permission_mode: "acceptEdits",
      }),
    );
    expect(parsed).toMatchObject({ event: "PreToolUse", permissionMode: "acceptEdits" });
  });

  it("replaces a heavy command whose knowledge deadline passed, keeping the call's other fields", async () => {
    const root = await repository();
    const result = await answer(root, "claude", {
      command: "pnpm test",
      timeout: 300_000,
      description: "Run tests",
    });
    expect(result?.hookSpecificOutput).toMatchObject({
      hookEventName: "PreToolUse",
      updatedInput: {
        command: `'${process.execPath}' '${entry}' check-slots acquire --shell-pid $$ --max-wait-seconds 150 || ${UNSLOTTED} && {\npnpm test\n}`,
        // The 150-second wait is added, so the command keeps its own 300 seconds.
        timeout: 450_000,
        description: "Run tests",
      },
      additionalContext: expect.stringContaining("host check slot"),
    });
    expect(result?.hookSpecificOutput).not.toHaveProperty("permissionDecision");
  });

  it.each(["default", "acceptEdits", "plan", null])(
    "leaves a heavy command as it is in permission mode %s, and says it runs without a slot",
    async (mode) => {
      const root = await repository();
      const result = await answer(root, "claude", { command: "pnpm test" }, mode);
      expect(result?.hookSpecificOutput?.updatedInput).toBeUndefined();
      expect(result?.hookSpecificOutput?.additionalContext).toContain(
        `refuses the replaced command in permission mode ${mode ?? "unknown"}`,
      );
    },
  );

  it("replaces a heavy command in auto mode too", async () => {
    const root = await repository();
    const result = await answer(root, "claude", { command: "tsc -p ." }, "auto");
    expect(result?.hookSpecificOutput?.updatedInput).toBeDefined();
  });

  it("leaves a light command alone", async () => {
    const root = await repository();
    const result = await answer(root, "claude", { command: "git status" });
    expect(result?.hookSpecificOutput?.updatedInput).toBeUndefined();
  });

  it("says a heavy check runs without a slot outside the hook runtime", async () => {
    const root = await repository();
    const saved = process.env.LERVO_TERMINAL_HOOK_RUNTIME;
    delete process.env.LERVO_TERMINAL_HOOK_RUNTIME;
    try {
      const result = await answer(root, "claude", { command: "tsc -p ." }, "bypassPermissions", {});
      expect(result?.hookSpecificOutput?.updatedInput).toBeUndefined();
      expect(result?.hookSpecificOutput?.additionalContext).toContain("runtime that holds slots");
    } finally {
      if (saved !== undefined) process.env.LERVO_TERMINAL_HOOK_RUNTIME = saved;
    }
  });

  it("never replaces a Codex command, which Codex would take only with allow", async () => {
    const root = await repository();
    const result = await answer(root, "codex", { command: "pnpm test" });
    expect(result?.hookSpecificOutput?.updatedInput).toBeUndefined();
  });
});

// pli_88758379: what the answer carries besides the work lines counts against the provider's limit,
// each part with the separator before the next.
describe("the room an answer leaves one more context", () => {
  it("is the limit when the answer carries nothing else", () => {
    expect(contextRoom(100, { kind: "none" }, [], null)).toBe(100);
  });

  it("takes away the contexts, the rewrite's line, the ending, and a separator after them", () => {
    const rewrite = { kind: "unslotted", context: "slot" } as const;
    expect(contextRoom(100, rewrite, ["knowledge"], "rules")).toBe(
      100 - "knowledge\n\nslot\n\nrules\n\n".length,
    );
  });
});
