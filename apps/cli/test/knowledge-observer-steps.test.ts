// pli_85ab3e21: each part of a real observe-knowledge run keeps its own failure, and the attention
// report reads what it kept. A part's failure comes from its real module, made to fail on demand.
import { appendFile, chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  keepKnowledgeObserverStep,
  readKnowledgeObserverFailures,
} from "../src/knowledge-observer-failures.js";
import { inspectOperatingAttention } from "../src/operating-attention-inspection.js";
import { observeTerminalKnowledgeDeliveries } from "../src/terminal-knowledge-observation.js";
import { withKnowledgeObserver } from "../src/terminal-knowledge-observer-lock.js";
import { knowledgeDeliveryStateDirectory } from "../src/terminal-knowledge-session.js";
import { repository, storeEvents, tool } from "./knowledge-delivery-fixture.js";

/** The kept failures; a record that does not read fails the test. */
const keptFailures = async (root: string) => {
  const reading = await readKnowledgeObserverFailures(root);
  if (reading.status !== "read")
    throw new Error(`the failure record does not read: ${reading.reason}`);
  return reading.failures;
};

const fail = vi.hoisted(() => ({ ruleChecks: false, sessionWrite: false }));

vi.mock("../src/terminal-turn-rules-record.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/terminal-turn-rules-record.js")>();
  return {
    ...actual,
    recordEndedTurnRuleChecks: async (
      ...args: Parameters<typeof actual.recordEndedTurnRuleChecks>
    ) => {
      if (fail.ruleChecks)
        throw Object.assign(new Error("rule checks not written"), { code: "EROFS" });
      return actual.recordEndedTurnRuleChecks(...args);
    },
  };
});

vi.mock("../src/terminal-knowledge-session.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/terminal-knowledge-session.js")>();
  return {
    ...actual,
    writeTerminalKnowledgeSession: async (
      ...args: Parameters<typeof actual.writeTerminalKnowledgeSession>
    ) => {
      if (fail.sessionWrite)
        throw Object.assign(new Error("session state not written"), { code: "ENOSPC" });
      return actual.writeTerminalKnowledgeSession(...args);
    },
  };
});

/** A Claude Code transcript record of the context a hook added, as the model received it. */
const contextRecord = (content: string) =>
  `${JSON.stringify({
    type: "attachment",
    attachment: { type: "hook_additional_context", hookEvent: "PreToolUse", content: [content] },
  })}\n`;

/**
 * A checkout with one delivery waiting to be observed in its session's transcript, which shows its
 * context, or, when `shown` is false, only that the call ran.
 */
async function waiting(shown = true): Promise<string> {
  const root = await repository();
  const transcriptPath = resolve(
    await mkdtemp(resolve(tmpdir(), "lervo-observer-steps-")),
    "session-1.jsonl",
  );
  await writeFile(transcriptPath, "");
  const read = await tool(
    root,
    "Read",
    { file_path: resolve(root, "apps/a.ts") },
    { transcript_path: transcriptPath },
  );
  const context = read.hookSpecificOutput!.additionalContext!;
  await appendFile(transcriptPath, contextRecord(shown ? context : "another hook's words"));
  return root;
}

const attention = async (root: string) =>
  (await inspectOperatingAttention({ repositoryRoot: root })).items.filter(
    (item) => item.kind === "knowledge_observer_failed",
  );

describe("each part of an observe-knowledge run keeps its failure (pli_85ab3e21)", () => {
  it("keeps a failed rule check record while the deliveries are still observed", async () => {
    const root = await waiting();
    fail.ruleChecks = true;
    try {
      expect(
        await observeTerminalKnowledgeDeliveries(root, new Date("2026-12-18T09:00:00.000Z")),
      ).toBe(1);
    } finally {
      fail.ruleChecks = false;
    }
    expect(await keptFailures(root)).toEqual([
      {
        step: "rule_checks",
        code: "EROFS: rule checks not written",
        firstAt: "2026-12-18T09:00:00.000Z",
        lastAt: "2026-12-18T09:00:00.000Z",
        failures: 1,
      },
    ]);
    expect(await storeEvents(root, "knowledge.delivery.observed")).toHaveLength(1);
    // The attention report reads what the run kept.
    expect(await attention(root)).toMatchObject([
      {
        itemId: "knowledge_observer_failed:rule_checks",
        step: "rule_checks",
        code: "EROFS: rule checks not written",
        failures: 1,
      },
    ]);
  });

  it("keeps a failed session until that session is observed again", async () => {
    // A delivery the transcript does not show leaves the session's delivered set, which is written.
    const root = await waiting(false);
    fail.sessionWrite = true;
    try {
      await observeTerminalKnowledgeDeliveries(root, new Date("2026-12-18T09:00:00.000Z"));
    } finally {
      fail.sessionWrite = false;
    }
    expect(await keptFailures(root)).toEqual([
      {
        step: "session",
        code: "ENOSPC: session state not written",
        firstAt: "2026-12-18T09:00:00.000Z",
        lastAt: "2026-12-18T09:00:00.000Z",
        failures: 1,
      },
    ]);
    expect(await attention(root)).toMatchObject([{ itemId: "knowledge_observer_failed:session" }]);
    // The session's delivery is still waiting, so the next run observes the session and clears it.
    // It was recorded before the write failed, so it is not recorded again.
    expect(
      await observeTerminalKnowledgeDeliveries(root, new Date("2026-12-18T09:10:00.000Z")),
    ).toBe(0);
    expect(await storeEvents(root, "knowledge.delivery.observed")).toHaveLength(1);
    expect(await keptFailures(root)).toEqual([]);
    expect(await attention(root)).toEqual([]);
  });

  it("clears what it kept once nothing waits on any part", async () => {
    const root = await repository();
    await keepKnowledgeObserverStep(root, "observer", "EACCES", new Date("2026-12-18T09:00:00Z"));
    await keepKnowledgeObserverStep(root, "session", "ENOSPC", new Date("2026-12-18T09:00:00Z"));
    expect(await attention(root)).toHaveLength(2);
    expect(await observeTerminalKnowledgeDeliveries(root)).toBe(0);
    expect(await keptFailures(root)).toEqual([]);
    expect(await attention(root)).toEqual([]);
  });

  it("throws both failures when a failed run cannot be kept", async () => {
    const root = await waiting();
    const lock = resolve(
      (await knowledgeDeliveryStateDirectory(root, true))!,
      "observer-slot.lock",
    );
    await withKnowledgeObserver(root, async () => null);
    const kept = resolve(root, ".lervo/state/knowledge");
    await mkdir(kept, { recursive: true });
    await chmod(lock, 0o000);
    await chmod(kept, 0o500);
    try {
      const failure = await observeTerminalKnowledgeDeliveries(root).catch(
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(AggregateError);
      expect((failure as AggregateError).errors).toMatchObject([
        { code: "EACCES", path: lock },
        { code: "EACCES" },
      ]);
    } finally {
      await chmod(kept, 0o700);
      await chmod(lock, 0o600);
    }
    expect(await keptFailures(root)).toEqual([]);
  });
});
