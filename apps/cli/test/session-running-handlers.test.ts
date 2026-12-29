// ADR-1099: a hosted session brings the handlers its worktree's settings lack. When the worktree gains
// one while the session runs, only the worktree's own answers; and a session start counts the rule
// parts of both files.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import {
  EVERY_REPLY_RULE_TITLES_HEADING,
  missingTerminalHandlers,
  SESSION_HANDLER_VARIABLE,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { rulePartHandlersAt, worktreeAnswersInstead } from "../src/session-running-handlers.js";
import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { everyReplyCheckout } from "./every-reply-fixture.js";
import { ruleId } from "./knowledge-store-fixture.js";

const COMMAND = "lervo terminal hook --provider claude --contract 2";
const roots: string[] = [];
beforeEach(async () => {
  const state = await folder();
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", state);
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(state, "no-user-settings"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function folder(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-session-handlers-"));
  roots.push(root);
  return root;
}

/** Writes a settings file that runs this release's handlers whose event and option `keeps` picks. */
async function writeSettings(path: string, keeps: (name: string) => boolean): Promise<void> {
  const hooks: Record<string, object[]> = {};
  for (const handler of missingTerminalHandlers("claude", [], true, COMMAND)) {
    if (!keeps(`${handler.event} ${handler.option}`)) continue;
    (hooks[handler.event] ??= []).push({
      ...(handler.matcher === undefined ? {} : { matcher: handler.matcher }),
      hooks: [{ type: "command", command: handler.command }],
    });
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify({ hooks }));
}
const worktreeSettings = (root: string) => join(root, ".claude/settings.json");

/** What the end of a batch gives the model, from the handler the session brought for `worktree`. */
async function sessionBatchEnd(worktree: string, cwd = worktree): Promise<string> {
  vi.stubEnv(SESSION_HANDLER_VARIABLE, worktree);
  const stdout: string[] = [];
  const input = { session_id: "s-1", cwd, hook_event_name: "PostToolBatch", tool_calls: [] };
  await runTerminalHookCommand(
    ["--provider", "claude", "--contract", "2", "--every-reply"],
    {
      cwd,
      stdin: async () => JSON.stringify(input),
      stdout: (message) => stdout.push(message),
      stderr: () => undefined,
    },
    { createTerminalStageObservation: () => new DisabledTerminalStageObservation() },
  );
  return stdout.join("");
}

describe("the handlers a session brings", () => {
  it("answers until the worktree's settings run the same handler, then leaves it to them", async () => {
    const root = await everyReplyCheckout(roots, [ruleId]);
    await writeSettings(worktreeSettings(root), (name) => !name.startsWith("PostToolBatch"));
    expect(await sessionBatchEnd(root)).toContain(EVERY_REPLY_RULE_TITLES_HEADING);
    await writeSettings(worktreeSettings(root), () => true);
    expect(await sessionBatchEnd(root)).toBe("");
  });

  it("asks the worktree the session started in, not the folder a call moved to", async () => {
    const root = await everyReplyCheckout(roots, [ruleId]);
    const started = await folder();
    await writeSettings(worktreeSettings(root), () => true);
    expect(await sessionBatchEnd(started, root)).toContain(EVERY_REPLY_RULE_TITLES_HEADING);
  });

  it("stands back for a rule part only at the sources the worktree runs it for", async () => {
    const root = await folder();
    await mkdir(join(root, ".claude"));
    const hooks = [{ type: "command", command: `${COMMAND} --rule-part 5` }];
    await writeFile(
      worktreeSettings(root),
      JSON.stringify({ hooks: { SessionStart: [{ matcher: "startup", hooks }] } }),
    );
    const instead = (source: string, rulePart: number, worktree: string | undefined = root) =>
      worktreeAnswersInstead(
        {
          provider: "claude",
          input: { event: "SessionStart", source },
          handler: null,
          rulePart,
        },
        worktree === "" ? {} : { [SESSION_HANDLER_VARIABLE]: worktree },
      );
    expect(await instead("startup", 5)).toBe(true);
    expect(await instead("compact", 5)).toBe(false);
    expect(await instead("startup", 6)).toBe(false);
    // The worktree's own handler names no worktree, so it always answers.
    expect(await instead("startup", 5, "")).toBe(false);
  });

  it("counts the rule parts of the worktree's settings and of the session's own file", async () => {
    const root = await folder();
    const state = process.env.LERVO_USER_STATE_DIRECTORY!;
    const early = (name: string) => /--rule-part [1-4]$/u.test(name);
    await writeSettings(worktreeSettings(root), early);
    await writeSettings(
      join(state, "hosted-settings/s-1.json"),
      (name) => name.includes("--rule-part") && !early(name),
    );
    const parts = (sessionId: string) => rulePartHandlersAt("claude", root, "compact", sessionId);
    expect(await parts("s-1")).toBe(8);
    expect(await parts("another")).toBe(4);
    expect(await parts("../hosted-settings/s-1")).toBe(4);
  });
});
