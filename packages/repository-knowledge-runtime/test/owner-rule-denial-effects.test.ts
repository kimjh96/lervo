import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { codexKnowledge } from "@lervo/adapter-codex/knowledge";
import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import type { KnowledgeRuleEnforcement } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  DENIAL_EFFECTS_PATH,
  readDenialEffects,
  runOwnerRuleDenialEffectCycle,
} from "../src/owner-rule-denial-effects.js";
import type { ReportedRule } from "../src/owner-rule-day-report.js";
import {
  TURN_JUDGMENT_RECORD_PATH,
  type TurnJudgmentEntry,
} from "../src/owner-rule-turn-judgments.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const now = new Date("2026-12-08T12:00:00.000Z");
const url = "https://github.com/acme/app/pull/7#pullrequestreview-11";
const line = (value: unknown) => JSON.stringify(value);
const call = (id: string, at: string, name: string, input: unknown) =>
  line({
    type: "assistant",
    timestamp: at,
    cwd: "/work/repo",
    message: { content: [{ type: "tool_use", id, name, input }] },
  });
const result = (id: string, at: string, content: string, error = false) =>
  line({
    type: "user",
    timestamp: at,
    message: {
      content: [
        { type: "tool_result", tool_use_id: id, content, ...(error ? { is_error: true } : {}) },
      ],
    },
  });

const profile = (check: string, decidedAt: string): KnowledgeRuleEnforcement => ({
  basedOn: `sha256:${"a".repeat(64)}`,
  points: [{ point: "tool_call", check }],
  none: null,
  noMechanism: [],
  by: "owner",
  evidenceRefs: [],
  decidedAt,
});
const github: ReportedRule = {
  ruleId: "rule_github",
  title: "Reviews stay in Lervo",
  state: "active",
  enforcement: profile("deny github_review", "2026-12-08T10:00:00.000Z"),
};
const orca: ReportedRule = {
  ruleId: "rule_orca",
  title: "Leave ~/orca alone",
  state: "active",
  enforcement: profile("deny path ~/orca", "2026-12-08T10:00:00.000Z"),
};
const rules =
  (...held: ReportedRule[]) =>
  async () => ({ rules: held, unreadable: [] });

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-denial-effects-"));
  roots.push(root);
  return root;
}

async function transcript(root: string, name: string, lines: string[]) {
  const path = resolve(root, `${name}.jsonl`);
  const text = `${lines.join("\n")}\n`;
  await writeFile(path, text);
  return { path, start: 0, end: Buffer.byteLength(text) };
}

const entry = (
  turnKey: string,
  range: TurnJudgmentEntry["transcript"],
  fields: Partial<TurnJudgmentEntry> = {},
): TurnJudgmentEntry => ({
  turnKey,
  at: "2026-12-08T11:00:00.000Z",
  updatedAt: "2026-12-08T11:00:00.000Z",
  agentId: "agt_noel",
  sessionDigest: `sha256:${turnKey}`,
  turnDigest: `sha256:${turnKey}`,
  provider: "claude",
  judge: null,
  status: "judged",
  rules: [],
  violations: [],
  transcript: range,
  ...fields,
});

async function judgments(root: string, entries: TurnJudgmentEntry[]) {
  const path = resolve(root, TURN_JUDGMENT_RECORD_PATH);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify({ schemaVersion: 1, entries }));
}

const cycle = (
  root: string,
  held = rules(github, orca),
  readings?: Map<string, KnowledgeDeliveryReading>,
) =>
  runOwnerRuleDenialEffectCycle({
    root,
    now,
    rules: held,
    home: "/Users/me",
    ...(readings === undefined ? {} : { readings }),
  });

describe("runOwnerRuleDenialEffectCycle (ADR-0761)", () => {
  it("records a posted review and a written path of an agent turn, once, by session and rule", async () => {
    const root = await repository();
    const range = await transcript(root, "turn", [
      call("t1", "2026-12-08T10:30:00.000Z", "Bash", { command: "gh pr review 7 --approve" }),
      result("t1", "2026-12-08T10:30:04.000Z", url),
      call("t2", "2026-12-08T10:31:00.000Z", "Write", {
        file_path: "/Users/me/orca/app/x.ts",
        content: "x",
      }),
      result("t2", "2026-12-08T10:31:01.000Z", "File created"),
      call("t3", "2026-12-08T10:32:00.000Z", "Bash", { command: "gh pr comment 7 --body ok" }),
      result("t3", "2026-12-08T10:32:01.000Z", "PreToolUse:Bash hook error: Refused", true),
    ]);
    await judgments(root, [entry("k1", range)]);

    expect(await cycle(root)).toEqual({ status: "audited", turns: 1, misses: 2 });
    const record = await readDenialEffects(root, now);
    expect(record).toEqual({
      status: "read",
      turns: [
        {
          turnKey: "k1",
          at: "2026-12-08T11:00:00.000Z",
          agentId: "agt_noel",
          sessionDigest: "sha256:k1",
          provider: "claude",
          coverage: "whole",
          misses: [
            {
              ruleId: "rule_github",
              title: "Reviews stay in Lervo",
              check: "deny github_review",
              effect: `posted ${url}`,
              at: "2026-12-08T10:30:04.000Z",
            },
            {
              ruleId: "rule_orca",
              title: "Leave ~/orca alone",
              check: "deny path ~/orca",
              effect: "wrote /Users/me/orca/app/x.ts, under ~/orca",
              at: "2026-12-08T10:31:01.000Z",
            },
          ],
        },
      ],
    });
    expect(await cycle(root)).toEqual({ status: "idle" });
    expect(await readDenialEffects(root, now)).toEqual(record);
  });

  it("checks each call only against denials decided before it ran, and none out of force", async () => {
    const root = await repository();
    const range = await transcript(root, "turn", [
      call("t1", "2026-12-08T09:59:59.000Z", "Bash", { command: "gh pr review 7" }),
      result("t1", "2026-12-08T10:00:01.000Z", url),
      call("t2", "2026-12-08T10:00:00.000Z", "Bash", { command: "gh pr review 8" }),
      result("t2", "2026-12-08T10:00:01.000Z", url),
    ]);
    await judgments(root, [entry("k1", range)]);
    const retired = { ...orca, ruleId: "rule_retired", state: "retired" as const };
    const superseded = { ...github, ruleId: "rule_superseded", state: "superseded" as const };
    expect(await cycle(root, rules(github, retired, superseded))).toMatchObject({ misses: 1 });
    const record = await readDenialEffects(root, now);
    expect(record.status === "read" && record.turns[0]!.misses.map((miss) => miss.ruleId)).toEqual([
      "rule_github",
    ]);
  });

  it("audits only settled agent turns of the last two days", async () => {
    const root = await repository();
    const range = await transcript(root, "turn", [
      call("t1", "2026-12-08T10:30:00.000Z", "Bash", { command: "gh pr review 7" }),
      result("t1", "2026-12-08T10:30:04.000Z", url),
    ]);
    await judgments(root, [
      entry("owner", range, { agentId: null }),
      entry("pending", range, { status: "pending", updatedAt: "2026-12-08T11:59:30.000Z" }),
      entry("running", range, { updatedAt: "2026-12-08T11:50:01.000Z" }),
      entry("old", range, { at: "2026-12-06T11:59:59.000Z" }),
      entry("settled", range, { updatedAt: "2026-12-08T11:50:00.000Z" }),
    ]);
    expect(await cycle(root)).toEqual({ status: "audited", turns: 1, misses: 1 });
    const record = await readDenialEffects(root, now);
    expect(record.status === "read" && record.turns.map((turn) => turn.turnKey)).toEqual([
      "settled",
    ]);
  });

  it("keeps a turn it could not read as unread, by why, never as audited clean", async () => {
    const root = await repository();
    const range = await transcript(root, "turn", [line({ type: "user" })]);
    const long = await transcript(root, "long", [
      line({ type: "user", pad: "x".repeat(1024 * 1024) }),
      call("t1", "2026-12-08T10:30:00.000Z", "Bash", { command: "gh pr review 7" }),
      result("t1", "2026-12-08T10:30:04.000Z", url),
    ]);
    await judgments(root, [
      entry("codex", range, { provider: "codex" }),
      entry("other", range, { provider: "gemini" }),
      entry("no-range", null),
      entry("gone", { path: resolve(root, "absent.jsonl"), start: 0, end: 10 }),
      entry("long", long),
    ]);
    // Codex's reading has no `turnToolResults` yet, and Gemini has no reading at all.
    expect(codexKnowledge.turnToolResults).toBeUndefined();
    await cycle(
      root,
      rules(github),
      new Map<string, KnowledgeDeliveryReading>([
        ["claude", claudeKnowledge],
        ["codex", codexKnowledge],
      ]),
    );
    const record = await readDenialEffects(root, now);
    expect(
      record.status === "read" &&
        record.turns.map((turn) => [turn.turnKey, turn.coverage, turn.unread, turn.misses.length]),
    ).toEqual([
      ["codex", "none", "provider", 0],
      ["gone", "none", "transcript", 0],
      ["long", "tail", undefined, 1],
      ["no-range", "none", "transcript", 0],
      ["other", "none", "provider", 0],
    ]);
  });

  it("leaves an unreadable record as it is, and drops audited turns past two days", async () => {
    const root = await repository();
    const path = resolve(root, DENIAL_EFFECTS_PATH);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{not json");
    await judgments(root, []);
    expect(await cycle(root)).toEqual({ status: "record_unreadable" });
    expect(await readFile(path, "utf8")).toBe("{not json");
    expect(await readDenialEffects(root, now)).toEqual({ status: "unreadable" });

    const kept = {
      turnKey: "old",
      agentId: "a",
      sessionDigest: "s",
      provider: "claude",
      coverage: "whole",
      misses: [],
    };
    await writeFile(
      path,
      JSON.stringify({
        schemaVersion: 1,
        turns: [
          { ...kept, at: "2026-12-06T11:59:59.000Z" },
          { ...kept, turnKey: "new", at: "2026-12-06T12:00:00.000Z" },
        ],
      }),
    );
    const record = await readDenialEffects(root, now);
    expect(record.status === "read" && record.turns.map((turn) => turn.turnKey)).toEqual(["new"]);
    await writeFile(
      path,
      JSON.stringify({ schemaVersion: 1, turns: [{ ...kept, coverage: "some" }] }),
    );
    expect(await readDenialEffects(root, now)).toEqual({ status: "unreadable" });
  });

  it("reads no judgment record it cannot read as no turns", async () => {
    const root = await repository();
    const path = resolve(root, TURN_JUDGMENT_RECORD_PATH);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{not json");
    expect(await cycle(root)).toEqual({ status: "judgments_unreadable" });
  });
});
