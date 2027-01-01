// ADR-0853: an emptied context is on record even when its start had nothing to give, so a rule that
// arrived whole before a compaction never reads as still held after it.
import { rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import type { TurnJudgmentEntry, TurnJudgmentViolation } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import { readRuleBreakReach } from "../src/rule-break-reach.js";
import { writeSessionPromptEvidence } from "../src/session-prompt-evidence.js";
import { deliverTerminalKnowledge } from "../src/terminal-knowledge-delivery.js";
import { readTerminalKnowledgeSession } from "../src/terminal-knowledge-session.js";
import { observeTerminalKnowledgeDeliveries } from "../src/terminal-knowledge-observation.js";
import { endTurnRuleChecksAtStop } from "../src/terminal-turn-rules-stop.js";
import { recordPromptRuleForms } from "../src/terminal-prompt-rule-forms.js";
import {
  deliveries,
  pathRule,
  repository,
  required,
  sessionStart,
  storeEvents,
  tool,
} from "./knowledge-delivery-fixture.js";

const launchId = `lch_${"a".repeat(24)}`;
const LAUNCH_VARIABLE = "LERVO_LAUNCH_ID";
const configured = process.env[LAUNCH_VARIABLE];
afterEach(() => {
  if (configured === undefined) delete process.env[LAUNCH_VARIABLE];
  else process.env[LAUNCH_VARIABLE] = configured;
});

/** How the path rule had reached the session by an act one second from now. */
async function pathRuleReach(root: string) {
  const now = Date.now();
  const path = join(root, "transcript.jsonl");
  await writeFile(
    path,
    `${JSON.stringify({ type: "assistant", timestamp: new Date(now + 1000).toISOString() })}\n`,
  );
  const violation = { ruleId: pathRule, at: 0 } as TurnJudgmentViolation;
  const reach = await readRuleBreakReach({
    root,
    entries: [
      {
        at: new Date(now).toISOString(),
        provider: "claude",
        sessionDigest: sha256("session-1"),
        violations: [violation],
        transcript: { path, start: 0, end: 1 },
      } as unknown as TurnJudgmentEntry,
    ],
    since: new Date(now - 60_000),
    agentId: null,
    now: new Date(now + 2000),
  });
  return reach.of(violation);
}

/** Leaves the evidence of a launch of session-1 whose system prompt carries `ruleIds`. */
async function launchCarrying(root: string, id: string, ...ruleIds: string[]) {
  // A session with no launch is sent both rules, and its state then holds the hash of each.
  const now = new Date();
  await deliverTerminalKnowledge({
    evidenceRoot: root,
    executionRoot: root,
    provider: "claude",
    providerSessionId: "session-hashes",
    calls: [{ kind: "write", paths: [resolve(root, "apps/a.ts")] }],
    characterLimit: 4000,
    occasion: "hashes",
    agentId: null,
    deadlineMs: Number.POSITIVE_INFINITY,
    now,
    environment: {},
  });
  const { delivered } = await readTerminalKnowledgeSession(root, "claude", "session-hashes");
  await writeSessionPromptEvidence({
    evidenceRoot: root,
    provider: "claude",
    providerSessionId: "session-1",
    launchId: id,
    rules: ruleIds.map((ruleId) => ({ ruleId, contentHash: delivered[ruleId]! })),
    instructionsDigest: "sha256:none",
    now,
  });
}

const write = (root: string) =>
  tool(root, "Write", { file_path: resolve(root, "apps/a.ts"), content: "export {};\n" });

const FULL = { lastForm: "full", heldInFull: true };
const GONE = { lastForm: "not_received", heldInFull: false };

describe("a compaction whose start gives nothing", () => {
  it("is recorded, so a path rule delivered before it is not held after it", async () => {
    const root = await repository(34);
    await rm(resolve(root, `docs/instructions/generated/${required}.md`));
    await sessionStart(root, "startup");
    await write(root);
    expect(await pathRuleReach(root)).toEqual(FULL);
    const before = (await deliveries(root)).length;
    await sessionStart(root, "compact");
    const recorded = (await deliveries(root)).slice(before);
    expect(recorded).toEqual([
      expect.objectContaining({
        trigger: "session_start",
        selectedRuleIds: [],
        contextStartedAt: expect.any(String),
      }),
    ]);
    expect(await pathRuleReach(root)).toEqual(GONE);
  });

  it("is recorded for a launched session, whose system prompt keeps only the launch's rules", async () => {
    const root = await repository(34);
    await launchCarrying(root, launchId, required);
    process.env[LAUNCH_VARIABLE] = launchId;
    await sessionStart(root, "startup");
    await write(root);
    expect(await pathRuleReach(root)).toEqual(FULL);
    await sessionStart(root, "compact");
    expect(await pathRuleReach(root)).toEqual(GONE);
  });

  it("is not claimed for a resumed session, which keeps its context", async () => {
    const root = await repository(34);
    await sessionStart(root, "startup");
    await write(root);
    await sessionStart(root, "resume");
    expect(await pathRuleReach(root)).toEqual(FULL);
  });
});

it("a relaunch that keeps the context drops the earlier launch's rule until a write brings it", async () => {
  const root = await repository(34);
  await launchCarrying(root, launchId, required, pathRule);
  process.env[LAUNCH_VARIABLE] = launchId;
  await sessionStart(root, "startup");
  expect(await pathRuleReach(root)).toEqual(FULL);
  const later = `lch_${"b".repeat(24)}`;
  await launchCarrying(root, later, required);
  process.env[LAUNCH_VARIABLE] = later;
  await sessionStart(root, "resume");
  expect((await pathRuleReach(root)).heldInFull).toBe(false);
  expect(JSON.stringify(await write(root))).toContain(`Owner rule ${pathRule}:`);
  expect(await pathRuleReach(root)).toEqual(FULL);
});

it("a relaunch's first write is held until the rule its system prompt dropped arrived", async () => {
  const root = await repository(34);
  await launchCarrying(root, launchId, required, pathRule);
  process.env[LAUNCH_VARIABLE] = launchId;
  await sessionStart(root, "startup");
  const later = `lch_${"b".repeat(24)}`;
  await launchCarrying(root, later, required);
  process.env[LAUNCH_VARIABLE] = later;
  await write(root);
  expect((await deliveries(root)).at(-1)).toMatchObject({
    decision: "deny",
    loadedRuleIds: [pathRule],
  });
});

it("a launch's first write counts as made with the rules its system prompt carries", async () => {
  const root = await repository(34);
  await launchCarrying(root, launchId, required, pathRule);
  process.env[LAUNCH_VARIABLE] = launchId;
  await write(root);
  await endTurnRuleChecksAtStop({
    workingDirectory: root,
    provider: "claude",
    providerSessionId: "session-1",
    now: new Date(),
  });
  await observeTerminalKnowledgeDeliveries(root, new Date());
  const [checked] = await storeEvents(root, "knowledge.turn.rules_checked");
  expect(checked).toMatchObject({ missingRules: [] });
  expect(checked!.heldRuleIds).toContain(pathRule);
});

it("records a prompt with no rule to end it only where every prompt starts a new context", async () => {
  const root = await repository(34);
  const occurredAt = "2026-12-22T00:00:00.000Z";
  const prompt = (provider: "claude" | "codex") =>
    recordPromptRuleForms({
      evidenceRoot: root,
      provider,
      providerSessionId: "session-1",
      agentId: null,
      ending: null,
      occurredAt,
      transcript: null,
    });
  await prompt("claude");
  expect(await deliveries(root)).toEqual([]);
  await prompt("codex");
  expect(await deliveries(root)).toEqual([
    expect.objectContaining({
      trigger: "prompt",
      ruleForms: [],
      subagentDigest: null,
      contextStartedAt: occurredAt,
    }),
  ]);
});

it("keeps the record of a command with more calls than a record names", async () => {
  const root = await repository(34);
  await sessionStart(root, "startup");
  const command = Array.from({ length: 300 }, (_, index) => `cat apps/${index}.ts`).join("\n");
  await tool(root, "Bash", { command });
  expect(await deliveries(root)).toContainEqual(
    expect.objectContaining({
      trigger: "tool_call",
      callKinds: ["read"],
      loadedRuleIds: [pathRule],
    }),
  );
});
