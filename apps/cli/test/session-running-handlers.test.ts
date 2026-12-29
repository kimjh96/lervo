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

import { answerAnySessionStart } from "../src/terminal-session-start-hook.js";
import { rulePartHandlersAt, worktreeAnswersInstead } from "../src/session-running-handlers.js";
import {
  LAUNCH_ID_VARIABLE,
  readSessionPromptEvidence,
  writeSessionPromptEvidence,
} from "../src/session-prompt-evidence.js";
import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { resolveTerminalRoots } from "../src/terminal-roots.js";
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

const partsAt = async (root: string, source: string, providerSessionId: string) => {
  const { evidenceRoot, executionRoot } = await resolveTerminalRoots(root).catch(() => ({
    evidenceRoot: root,
    executionRoot: root,
  }));
  return rulePartHandlersAt({
    provider: "claude",
    evidenceRoot,
    executionRoot,
    source,
    providerSessionId,
  });
};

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
    const parts = (sessionId: string) => partsAt(root, "compact", sessionId);
    expect(await parts("s-1")).toBe(8);
    expect(await parts("another")).toBe(4);
    expect(await parts("../hosted-settings/s-1")).toBe(4);
  });

  it("counts the launch's own parts after a clear gave its session another ID", async () => {
    const root = await everyReplyCheckout(roots, [ruleId]);
    const early = (name: string) => /--rule-part [1-4]$/u.test(name);
    await writeSettings(worktreeSettings(root), early);
    await writeSettings(
      join(process.env.LERVO_USER_STATE_DIRECTORY!, "hosted-settings/s-1.json"),
      (name) => name.includes("--rule-part") && !early(name),
    );
    const { evidenceRoot } = await resolveTerminalRoots(root);
    const launchId = `lch_${"a".repeat(24)}`;
    await writeSessionPromptEvidence({
      evidenceRoot,
      provider: "claude",
      providerSessionId: "s-1",
      launchId,
      rules: [],
      instructionsDigest: "sha256:1",
      now: new Date(),
    });
    vi.stubEnv(LAUNCH_ID_VARIABLE, launchId);
    vi.stubEnv("CLAUDE_PID", "100");
    const start = (providerSessionId: string, source: "clear" | "startup", part: number | null) =>
      answerAnySessionStart(
        part,
        { cwd: root, stdin: async () => "", stdout: () => undefined, stderr: () => undefined },
        "claude",
        { event: "SessionStart", providerSessionId, source },
        performance.now(),
      );
    await start("s-1", "startup", null);
    // All handlers of the start run at once, and the count holds for a later compaction.
    await Promise.all([1, 4, 5, 8].map((part) => start("s-2", "clear", part)));
    expect(await partsAt(root, "clear", "s-2")).toBe(8);
    expect(await partsAt(root, "compact", "s-2")).toBe(8);
    // Cleared again, and a process an agent started, which inherits the launch ID.
    await start("s-3", "clear", 1);
    expect(await partsAt(root, "clear", "s-3")).toBe(8);
    vi.stubEnv("CLAUDE_PID", "200");
    await start("child", "startup", null);
    expect(await partsAt(root, "startup", "child")).toBe(4);
    // Its own clear gives it nothing of the launch either: its system prompt holds none of it.
    await start("child-2", "clear", null);
    expect(await partsAt(root, "clear", "child-2")).toBe(4);
    const held = (providerSessionId: string) =>
      readSessionPromptEvidence({
        evidenceRoot,
        provider: "claude",
        providerSessionId,
        environment: process.env,
      });
    expect(await held("child-2")).toBeNull();
    expect(await held("s-2")).not.toBeNull();
    // A process that names itself in no way takes nothing.
    vi.stubEnv("CLAUDE_PID", undefined);
    await start("s-4", "clear", null);
    expect(await partsAt(root, "clear", "s-4")).toBe(4);
  });

  it("says once, with its code, that a clear could not take the launch's evidence along", async () => {
    const root = await everyReplyCheckout(roots, [ruleId]);
    const { evidenceRoot } = await resolveTerminalRoots(root);
    // A file where the evidence directory belongs: it cannot be listed, which is not "none there".
    const directory = join(evidenceRoot, ".lervo/state/terminal-integration/session-prompt");
    await mkdir(dirname(directory), { recursive: true });
    await writeFile(directory, "");
    vi.stubEnv(LAUNCH_ID_VARIABLE, `lch_${"a".repeat(24)}`);
    vi.stubEnv("CLAUDE_PID", "100");
    const told: string[] = [];
    const answers: string[] = [];
    for (const part of [null, 1])
      await answerAnySessionStart(
        part,
        {
          cwd: root,
          stdin: async () => "",
          stdout: (message) => answers.push(message),
          stderr: (message) => told.push(message),
        },
        "claude",
        { event: "SessionStart", providerSessionId: "s-2", source: "clear" },
        performance.now(),
      );
    expect(
      told.filter((line) => line.startsWith("launch_evidence_not_kept (ENOTDIR)")),
    ).toHaveLength(1);
    expect(answers).toHaveLength(2);
  });
});
