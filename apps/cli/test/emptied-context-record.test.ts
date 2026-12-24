// ADR-0853: an emptied context is on record even when its start had nothing to give, so a rule that
// arrived whole before a compaction never reads as still held after it.
import { rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import type { TurnJudgmentEntry, TurnJudgmentViolation } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import { readRuleBreakReach } from "../src/rule-break-reach.js";
import { writeSessionPromptEvidence } from "../src/session-prompt-evidence.js";
import { recordPromptRuleForms } from "../src/terminal-prompt-rule-forms.js";
import { loadRepositoryRuleSet } from "../src/terminal-repository-rule-set.js";
import {
  deliveries,
  pathRule,
  repository,
  required,
  sessionStart,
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

const write = (root: string) =>
  tool(root, "Write", { file_path: resolve(root, "apps/a.ts"), content: "export {};\n" });

const FULL = { lastForm: "full", heldInFull: true };
const GONE = { lastForm: "not_received", heldInFull: false };

describe("a compaction whose start gives nothing", () => {
  it("is recorded, so a path rule delivered before it is not held after it", async () => {
    const root = await repository(31);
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
    const root = await repository(31);
    const loaded = await loadRepositoryRuleSet({
      evidenceRoot: root,
      executionRoot: root,
      hook: "test",
      now: new Date(),
    });
    await writeSessionPromptEvidence({
      evidenceRoot: root,
      provider: "claude",
      providerSessionId: "session-1",
      launchId,
      rules: loaded
        .set!.rules.filter(({ ruleId }) => ruleId === required)
        .map(({ ruleId, contentHash }) => ({ ruleId, contentHash })),
      instructionsDigest: "sha256:none",
      now: new Date(),
    });
    process.env[LAUNCH_VARIABLE] = launchId;
    await sessionStart(root, "startup");
    await write(root);
    expect(await pathRuleReach(root)).toEqual(FULL);
    await sessionStart(root, "compact");
    expect(await pathRuleReach(root)).toEqual(GONE);
  });

  it("is not claimed for a resumed session, which keeps its context", async () => {
    const root = await repository(31);
    await sessionStart(root, "startup");
    await write(root);
    await sessionStart(root, "resume");
    expect(await pathRuleReach(root)).toEqual(FULL);
  });
});

it("records a prompt with no rule to end it only where every prompt starts a new context", async () => {
  const root = await repository(31);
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
    expect.objectContaining({ trigger: "prompt", ruleForms: [], contextStartedAt: occurredAt }),
  ]);
});

it("keeps the record of a command with more calls than a record names", async () => {
  const root = await repository(31);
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
