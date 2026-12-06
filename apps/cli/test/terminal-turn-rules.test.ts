import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { KnowledgeRuleProfile } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { promptKnowledge } from "../src/terminal-knowledge-hooks.js";
import { observeTerminalKnowledgeDeliveries } from "../src/terminal-knowledge-observation.js";
import {
  readTerminalKnowledgeSession,
  writeTerminalKnowledgeSession,
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
} from "../src/terminal-knowledge-session.js";
import {
  MAXIMUM_TURN_RULES,
  turnRuleCheckFields,
  withCheckedWrites,
  withTurnChecksEnded,
  withUncheckedWrite,
  type TurnRuleCheckState,
  type TurnRuleChecks,
} from "../src/terminal-turn-rules.js";
import { endTurnRuleChecksAtStop, endedTurnRecord } from "../src/terminal-turn-rules-record.js";
import { pathRule, repository, required, storeEvents, tool } from "./knowledge-delivery-fixture.js";

const now = new Date("2026-12-06T08:00:00.000Z");
const empty: TurnRuleCheckState = {};

function rule(id: string, fields: Partial<KnowledgeRuleProfile> = {}): KnowledgeRuleProfile {
  return {
    ruleId: `rule_${id.repeat(24)}`,
    title: id,
    text: `# ${id}\n`,
    contentHash: `sha256:${id.repeat(64)}`,
    weight: "normal",
    scope: { paths: ["apps/**"], roles: [], phases: [], actions: [] },
    state: "active",
    dormantBecause: null,
    ...fields,
  };
}

const write = (...paths: string[]) => ({ kind: "write", paths }) as const;
/** The running turn after one call that writes `paths`; every such call starts one. */
const checks = (
  rules: readonly KnowledgeRuleProfile[],
  delivered: Record<string, string>,
  paths = ["apps/a.ts"],
): TurnRuleChecks =>
  withCheckedWrites(empty, {
    rules,
    triggers: [write(...paths)],
    delivered,
    version: 7,
    agentId: null,
    now,
  }).turnChecks!;

describe("which owner rules a turn's writes were checked against (pli_c15a8772)", () => {
  it("counts a rule as held only when the session held its current full text before the call", () => {
    const held = rule("a");
    const missing = rule("b");
    const older = rule("c");
    const named = rule("d");
    const titled = rule("e", { weight: "reference" });
    const delivered = {
      [held.ruleId]: held.contentHash,
      [older.ruleId]: "sha256:old",
      [named.ruleId]: `named:${named.contentHash}`,
      [titled.ruleId]: titled.contentHash,
    };
    expect(checks([held, missing, older, named, titled], delivered)?.rules).toEqual({
      [held.ruleId]: "held",
      [missing.ruleId]: "not_received",
      [older.ruleId]: "older_text",
      [named.ruleId]: "title_only",
      [titled.ruleId]: "title_only",
    });
  });

  it("leaves out rules for every action, rules for other paths, and retired rules", () => {
    const everywhere = rule("a", { scope: { paths: [], roles: [], phases: [], actions: [] } });
    const elsewhere = rule("b", {
      scope: { paths: ["docs/**"], roles: [], phases: [], actions: [] },
    });
    const retired = rule("c", { state: "retired" });
    expect(checks([everywhere, elsewhere, retired], {})?.rules).toEqual({});
    expect(
      withCheckedWrites(
        {},
        {
          rules: [],
          triggers: [{ kind: "read", paths: ["apps/a.ts"] }],
          delivered: {},
          version: 1,
          agentId: null,
          now,
        },
      ),
    ).toEqual({});
  });

  it("keeps a rule missing for the turn once any write ran without it, with its first reason", () => {
    const scoped = rule("a");
    const first = checks([scoped], {});
    const second = withCheckedWrites(
      { turnChecks: first },
      {
        rules: [scoped],
        triggers: [write("apps/b.ts", "apps/a.ts")],
        delivered: { [scoped.ruleId]: scoped.contentHash },
        version: 8,
        agentId: `agt_${"c".repeat(24)}`,
        now,
      },
    ).turnChecks;
    expect(second).toMatchObject({
      startedAt: now.toISOString(),
      version: 8,
      agentId: `agt_${"c".repeat(24)}`,
      paths: ["apps/a.ts", "apps/b.ts"],
      rules: { [scoped.ruleId]: "not_received" },
    });
  });

  it("counts selections beyond the rules one record keeps, and writes the hook could not check", () => {
    const many = Array.from({ length: MAXIMUM_TURN_RULES + 2 }, (_, index) =>
      rule("a", { ruleId: `rule_${index.toString(16).padStart(24, "0")}` }),
    );
    const turn = checks(many, {});
    expect(Object.keys(turn!.rules)).toHaveLength(MAXIMUM_TURN_RULES);
    expect(turn!.uncountedSelections).toBe(2);
    expect(
      withUncheckedWrite(withUncheckedWrite(empty, now), now).turnChecks?.uncheckedWrites,
    ).toBe(2);
  });

  it("ends a turn into an event of IDs and counts only, and reads it back from the state", () => {
    const held = rule("a");
    const missing = rule("b");
    const ended = withTurnChecksEnded<TurnRuleCheckState>(
      { turnChecks: checks([held, missing], { [held.ruleId]: held.contentHash }, ["apps/x.ts"]) },
      { provider: "claude", providerSessionId: "session-1", endedBy: "stop" },
    );
    expect(ended.turnChecks).toBeUndefined();
    expect(turnRuleCheckFields(JSON.parse(JSON.stringify(ended)))).toEqual(ended);
    const record = endedTurnRecord(ended.endedTurnChecks![0]!);
    expect(record).toMatchObject({
      adapter: "claude",
      endedBy: "stop",
      version: 7,
      writtenPaths: 1,
      uncheckedWrites: 0,
      heldRuleIds: [held.ruleId],
      missingRules: [{ itemId: missing.ruleId, reason: "not_received" }],
      uncountedRules: 0,
    });
    expect(JSON.stringify(record)).not.toContain("apps/x.ts");
    expect(JSON.stringify(record)).not.toContain("session-1");
    expect(
      withTurnChecksEnded({}, { provider: "claude", providerSessionId: "s", endedBy: "stop" }),
    ).toEqual({});
  });

  it("records the rules a written path selected after Stop once the writer selects 23", async () => {
    const root = await repository(23);
    const edit = () =>
      tool(root, "Edit", {
        file_path: resolve(root, "apps/a.ts"),
        old_string: "x",
        new_string: "y",
      });
    // ADR-0729: the write is denied until the session holds every rule its path selects.
    let answer = await edit();
    for (
      let retry = 0;
      answer.hookSpecificOutput?.permissionDecision === "deny" && retry < 5;
      retry++
    )
      answer = await edit();
    expect(answer.hookSpecificOutput?.permissionDecision).not.toBe("deny");
    const session = await readTerminalKnowledgeSession(root, "claude", "session-1");
    expect(session.turnChecks).toMatchObject({
      paths: ["apps/a.ts"],
      rules: { [pathRule]: "held" },
    });
    expect(session.turnChecks!.rules[required]).toBeUndefined();

    await endTurnRuleChecksAtStop({
      workingDirectory: root,
      provider: "claude",
      providerSessionId: "session-1",
    });
    const ended = (await readTerminalKnowledgeSession(root, "claude", "session-1")).endedTurnChecks;
    expect(ended).toHaveLength(1);
    await observeTerminalKnowledgeDeliveries(root, now);
    const recorded = await storeEvents(root, "knowledge.turn.rules_checked");
    expect(recorded).toEqual([
      expect.objectContaining({
        adapter: "claude",
        agentId: null,
        endedBy: "stop",
        writtenPaths: 1,
        uncheckedWrites: 0,
        heldRuleIds: [pathRule],
        missingRules: [],
        uncountedRules: 0,
      }),
    ]);
    expect(
      (await readTerminalKnowledgeSession(root, "claude", "session-1")).endedTurnChecks,
    ).toBeUndefined();
    // A hook that brings the ended turn back records nothing new.
    await writeTerminalKnowledgeSession(root, "claude", "session-1", {
      ...(await readTerminalKnowledgeSession(root, "claude", "session-1")),
      endedTurnChecks: ended!,
    });
    await observeTerminalKnowledgeDeliveries(root, now);
    expect(await storeEvents(root, "knowledge.turn.rules_checked")).toHaveLength(1);
  });

  it("judges a write by what the session held before the answer that let it run", async () => {
    const root = await repository(23);
    const reference = `rule_${"4".repeat(24)}`;
    await writeFile(
      resolve(root, `docs/instructions/generated/${reference}.md`),
      `---\nlervo:\n  durableInstruction:\n    ruleId: ${reference}\n    weight: reference\n    scope:\n      paths: [notes/**]\n---\n\n# Keep notes short\n\nOne line each.\n`,
    );
    // A read brings the rules for every action, so the write is not denied for them.
    await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    const answer = await tool(root, "Write", {
      file_path: resolve(root, "notes/a.md"),
      content: "x",
    });
    // The answer that let the write run carried the title line after the write was made.
    expect(answer.hookSpecificOutput?.permissionDecision).toBeUndefined();
    expect(answer.hookSpecificOutput?.additionalContext).toContain("Keep notes short");
    const session = await readTerminalKnowledgeSession(root, "claude", "session-1");
    expect(session.turnChecks?.rules).toEqual({ [reference]: "not_received" });
  });

  it("drops ended turns unrecorded while the writer is below 23", async () => {
    const root = await repository(22);
    await writeTerminalKnowledgeSession(root, "claude", "session-1", {
      ...EMPTY_TERMINAL_KNOWLEDGE_SESSION,
      ...withTurnChecksEnded(
        { turnChecks: checks([rule("a")], {}) },
        { provider: "claude", providerSessionId: "session-1", endedBy: "stop" },
      ),
    });
    await observeTerminalKnowledgeDeliveries(root, now);
    expect(await storeEvents(root, "knowledge.turn.rules_checked")).toEqual([]);
    expect(
      (await readTerminalKnowledgeSession(root, "claude", "session-1")).endedTurnChecks,
    ).toBeUndefined();
  });

  it("ends a turn whose Stop never ran at the next prompt", async () => {
    const root = await repository(23);
    await writeTerminalKnowledgeSession(root, "claude", "session-1", {
      ...EMPTY_TERMINAL_KNOWLEDGE_SESSION,
      preToolHookObservedAt: now.toISOString(),
      writtenPaths: ["apps/a.ts"],
      turnChecks: checks([rule("a")], {}),
    });
    await promptKnowledge({
      evidenceRoot: root,
      executionRoot: root,
      provider: "claude",
      providerSessionId: "session-1",
      agentId: null,
      deadline: performance.now() + 5_000,
      now,
    });
    const session = await readTerminalKnowledgeSession(root, "claude", "session-1");
    expect(session.writtenPaths).toBeUndefined();
    expect(session.turnChecks).toBeUndefined();
    expect(session.endedTurnChecks).toEqual([
      expect.objectContaining({ endedBy: "next_prompt", writtenPaths: 1 }),
    ]);
  });
});
