// A detached terminal hook step's failure is kept and shown, never swallowed (pli_85ab3e21).
import { appendFile, chmod, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { formatOperatingAttention } from "../src/operating-attention-format.js";
import { createOperatingAttentionReport } from "../src/operating-attention-projection.js";
import { observeTerminalKnowledgeDeliveries } from "../src/terminal-knowledge-observation.js";
import { withKnowledgeObserver } from "../src/terminal-knowledge-observer-lock.js";
import { knowledgeDeliveryStateDirectory } from "../src/terminal-knowledge-session.js";
import { readTerminalStepFailures, runTerminalStep } from "../src/terminal-step-failures.js";
import { repository, storeEvents, tool } from "./knowledge-delivery-fixture.js";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 18, 9, minute));

const report = (failures: Awaited<ReturnType<typeof readTerminalStepFailures>>, observedAt: Date) =>
  createOperatingAttentionReport({
    projectId: "prj_0123456789abcdef",
    workstream: null,
    workstreamFreshness: null,
    canonicalization: { coverage: "complete", candidates: [] },
    knowledgeLifecycle: { coverage: "complete", issues: [] },
    terminalStepFailures: failures,
    observedAt,
  });

/** A checkout with one pre-tool delivery the transcript shows reached the model. */
async function checkoutWithDelivery(): Promise<string> {
  const root = await repository();
  const transcripts = await mkdtemp(resolve(tmpdir(), "lervo-step-transcript-"));
  onTestFinished(() => rm(transcripts, { recursive: true, force: true }));
  const transcriptPath = resolve(transcripts, "session-1.jsonl");
  await writeFile(transcriptPath, `${JSON.stringify({ type: "user", message: "hi" })}\n`);
  const read = await tool(
    root,
    "Read",
    { file_path: resolve(root, "apps/a.ts") },
    { transcript_path: transcriptPath },
  );
  const content = read.hookSpecificOutput!.additionalContext!;
  await appendFile(
    transcriptPath,
    `${JSON.stringify({ type: "attachment", attachment: { type: "hook_additional_context", hookEvent: "PreToolUse", content: [content] } })}\n`,
  );
  return root;
}

/** The observer slot's lock, found as the one file a first observer leaves in the state directory. */
async function slotLockPath(root: string): Promise<string> {
  const directory = (await knowledgeDeliveryStateDirectory(root, true))!;
  const before = new Set(await readdir(directory));
  await withKnowledgeObserver(root, async () => null);
  const added = (await readdir(directory)).filter((name) => !before.has(name));
  expect(added).toHaveLength(1);
  return resolve(directory, added[0]!);
}

describe("a detached terminal hook step that fails (rule_71ba2fb3)", () => {
  it("keeps an observer that cannot open its slot lock as a failure the report shows, until a run succeeds", async () => {
    const root = await checkoutWithDelivery();
    const lock = await slotLockPath(root);
    await chmod(lock, 0o000);
    // The checkout may already be gone when the test ends; then there is nothing to restore.
    onTestFinished(() => chmod(lock, 0o600).catch(() => undefined));
    const observe = (now: Date) =>
      runTerminalStep({
        cwd: root,
        step: "observe_knowledge",
        now,
        run: (cwd) => observeTerminalKnowledgeDeliveries(cwd, now),
      });

    await expect(observe(at(0))).resolves.toBeUndefined();
    await observe(at(5));
    const failures = await readTerminalStepFailures(root);
    expect(failures).toEqual([
      {
        step: "observe_knowledge",
        errorKind: "EACCES",
        message: expect.stringContaining("EACCES") as string,
        firstAt: at(0).toISOString(),
        lastAt: at(5).toISOString(),
        failures: 2,
      },
    ]);
    expect(await storeEvents(root, "knowledge.delivery.observed")).toEqual([]);

    const shown = report(failures, at(10));
    expect(shown.items).toEqual([
      expect.objectContaining({
        kind: "terminal_step_failed",
        itemId: "terminal_step_failed:observe_knowledge",
        errorKind: "EACCES",
        since: at(5).toISOString(),
        ageSeconds: 600,
        failures: 2,
        actionOwner: "agent",
        requiresUserAction: false,
        blocking: false,
      }),
    ]);
    expect(shown.items[0]!.instruction).toContain("injection stays unknown");
    expect(formatOperatingAttention(shown)).toContain(
      "observe_knowledge · EACCES · failed 2 times",
    );

    await chmod(lock, 0o600);
    await observe(at(15));
    expect(await readTerminalStepFailures(root)).toEqual([]);
    expect(await storeEvents(root, "knowledge.delivery.observed")).toHaveLength(1);
  });

  it("names an error without a code by its name, and keeps each step's failure apart", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-terminal-step-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    await runTerminalStep({
      cwd: root,
      step: "settle_turns",
      now: at(0),
      run: () => Promise.reject(new TypeError("no settlement directory")),
    });
    await runTerminalStep({ cwd: root, step: "observe_knowledge", now: at(1), run: async () => 0 });

    expect(await readTerminalStepFailures(root)).toEqual([
      {
        step: "settle_turns",
        errorKind: "TypeError",
        message: "no settlement directory",
        firstAt: at(0).toISOString(),
        lastAt: at(0).toISOString(),
        failures: 1,
      },
    ]);
  });
});
