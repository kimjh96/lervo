// The rules for every reply on a computer too loaded to read them at once: what a prompt's answer
// waits for, with the read of the set held back.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ExecutionStageId } from "@lervo/execution-contract";

import { EVERY_REPLY_RULES_HEADING } from "@lervo/repository-knowledge";
import { DEGRADED_OWNER_RULES_LINE } from "../src/terminal-degraded-context.js";
import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { everyReplyCheckout } from "./every-reply-fixture.js";
import { limitedTo } from "./hook-delivery-fixture.js";
import { ruleId } from "./knowledge-store-fixture.js";

/** Holds the ending's read back once it began; every other read of the set is left as it is. */
let heldBack: () => Promise<void> = () => Promise.resolve();
vi.mock("../src/terminal-repository-rule-set.js", async (original) => {
  const actual = await original<typeof import("../src/terminal-repository-rule-set.js")>();
  return {
    ...actual,
    loadRepositoryRuleSet: async (...input: Parameters<typeof actual.loadRepositoryRuleSet>) => {
      if ("form" in input[0]) await heldBack();
      return actual.loadRepositoryRuleSet(...input);
    },
  };
});

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  limitedTo({ everyReplyEnding: 1_500 });
  const state = await mkdtemp(resolve(tmpdir(), "lervo-late-rules-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A prompt whose preparation takes two seconds longer than its stages do. */
class SlowAssembly extends DisabledTerminalStageObservation {
  override async measure<T>(stage: ExecutionStageId, operation: () => Promise<T>): Promise<T> {
    if (stage === "context_assembly") await new Promise((done) => setTimeout(done, 2_000));
    return super.measure(stage, operation);
  }
}

/** The answer to a prompt in a fresh checkout, whose stray lineage file fails it when kept. */
async function promptContext(input: {
  fails: boolean;
  observation: DisabledTerminalStageObservation;
}): Promise<{ context: string; took: number }> {
  const root = await everyReplyCheckout(roots, [ruleId]);
  if (!input.fails)
    await rm(resolve(root, ".lervo/knowledge/source-lineage/ab"), { recursive: true });
  const startedAt = performance.now();
  const stdout: string[] = [];
  await runTerminalHookCommand(
    ["--provider", "claude", "--contract", "2"],
    {
      cwd: root,
      stdin: async () =>
        JSON.stringify({
          session_id: "session-1",
          cwd: root,
          hook_event_name: "UserPromptSubmit",
          prompt: "Fix the README",
        }),
      stdout: (message) => stdout.push(message),
      stderr: () => undefined,
    },
    { createTerminalStageObservation: () => input.observation },
  );
  return {
    context: JSON.parse(stdout.join("")).hookSpecificOutput.additionalContext,
    took: performance.now() - startedAt,
  };
}

it.each([true, false])(
  "ends a late answer with rules read past the ending's own budget (failed: %s)",
  async (fails) => {
    heldBack = () => new Promise((done) => setTimeout(done, 2_500));
    const { context } = await promptContext({ fails, observation: new SlowAssembly() });
    expect(context.includes("Lervo context degraded (")).toBe(fails);
    expect(context).toContain(EVERY_REPLY_RULES_HEADING);
  },
);

it.each([true, false])(
  "answers without rules whose read does not end, well before the deadline (failed: %s)",
  async (fails) => {
    heldBack = () => new Promise(() => undefined);
    const observation = new DisabledTerminalStageObservation();
    const { context, took } = await promptContext({ fails, observation });
    expect(took).toBeLessThan(10_000);
    expect(context.includes("Lervo context degraded (")).toBe(fails);
    expect(context).not.toContain(EVERY_REPLY_RULES_HEADING);
    if (fails) expect(context).toContain(DEGRADED_OWNER_RULES_LINE);
  },
  30_000,
);
