// ADR-0717: the knowledge pre-tool hook replaces a heavy shell command even when its knowledge work
// ran out of time, and leaves light commands and providers without a rewrite alone.
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ParsedPreToolUseInput } from "../src/terminal-hook-contract.js";
import { answerKnowledgeHook } from "../src/terminal-knowledge-hooks.js";
import { repository } from "./knowledge-delivery-fixture.js";

const now = new Date("2026-12-04T08:30:00.000Z");
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true });
});

/** A directory holding an executable `lervo`, to stand for the session's PATH. */
async function cliDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "lervo-check-slot-cli-"));
  directories.push(directory);
  await writeFile(join(directory, "lervo"), "#!/bin/sh\n");
  await chmod(join(directory, "lervo"), 0o755);
  return directory;
}

async function answer(
  root: string,
  provider: "claude" | "codex",
  toolInput: Record<string, unknown>,
  environment: NodeJS.ProcessEnv,
) {
  const input: ParsedPreToolUseInput = {
    event: "PreToolUse",
    providerSessionId: "session-1",
    toolName: "Bash",
    toolInput,
    toolUseId: "toolu_heavy",
    workingDirectory: root,
  };
  const output: string[] = [];
  // A budget already spent: the knowledge deadline passes before its work starts.
  await answerKnowledgeHook(
    input,
    provider,
    { cwd: root, stdout: (line) => output.push(line) },
    now,
    environment,
    0,
  );
  return JSON.parse(output.join("")) as { hookSpecificOutput?: Record<string, unknown> };
}

describe("the knowledge hook's heavy check rewrite (ADR-0717)", () => {
  it("replaces a heavy command whose knowledge deadline passed, keeping the call's other fields", async () => {
    const root = await repository();
    const bin = await cliDirectory();
    const result = await answer(
      root,
      "claude",
      { command: "pnpm test", timeout: 300_000, description: "Run tests" },
      { PATH: bin, HOME: "/nonexistent" },
    );
    expect(result.hookSpecificOutput).toMatchObject({
      hookEventName: "PreToolUse",
      updatedInput: {
        command: `'${join(bin, "lervo")}' host check-slots acquire --shell-pid $$ --max-wait-seconds 150 && {\npnpm test\n}`,
        timeout: 300_000,
        description: "Run tests",
      },
      additionalContext: expect.stringContaining("host check slot"),
    });
    expect(result.hookSpecificOutput).not.toHaveProperty("permissionDecision");
  });

  it("leaves a light command alone", async () => {
    const root = await repository();
    const result = await answer(
      root,
      "claude",
      { command: "git status" },
      {
        PATH: await cliDirectory(),
      },
    );
    expect(result.hookSpecificOutput?.updatedInput).toBeUndefined();
  });

  it("says a heavy check runs without a slot when no lervo CLI is found", async () => {
    const root = await repository();
    const result = await answer(
      root,
      "claude",
      { command: "tsc -p ." },
      {
        PATH: "/nonexistent",
        HOME: "/nonexistent",
      },
    );
    expect(result.hookSpecificOutput?.updatedInput).toBeUndefined();
    expect(result.hookSpecificOutput?.additionalContext).toContain(
      "runs without a host check slot",
    );
  });

  it("never replaces a Codex command, which Codex would take only with allow", async () => {
    const root = await repository();
    const result = await answer(
      root,
      "codex",
      { command: "pnpm test" },
      {
        PATH: await cliDirectory(),
      },
    );
    expect(result.hookSpecificOutput?.updatedInput).toBeUndefined();
  });
});
