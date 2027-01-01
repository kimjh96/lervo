import { readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  knowledgeRuleDeliveredToken,
  sha256,
  type KnowledgeRuleProfile,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { providerCheckId } from "../src/knowledge-late-check.js";
import { deliverTerminalKnowledge } from "../src/terminal-knowledge-delivery.js";
import { promptKnowledge } from "../src/terminal-session-knowledge.js";
import { observeTerminalKnowledgeDeliveries } from "../src/terminal-knowledge-observation.js";
import {
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  knowledgeSessionKey,
  readTerminalKnowledgeSession,
  writeTerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";
import {
  checkedWriteLine,
  endedTurnRecord,
  MAXIMUM_TURN_RULES,
  parseTurnWriteLine,
  turnRuleState,
  uncheckedWriteLine,
  type TurnWriteLine,
} from "../src/terminal-turn-rules.js";
import {
  appendTurnWriteLine,
  countUncheckedWrites,
  listEndedTurns,
  MAXIMUM_ENDED_TURNS,
  MAXIMUM_RUNNING_TURNS,
} from "../src/terminal-turn-rules-record.js";
import { endTurnRuleChecksAtStop } from "../src/terminal-turn-rules-stop.js";
import { pathRule, repository, required, storeEvents, tool } from "./knowledge-delivery-fixture.js";

const now = new Date("2026-12-06T08:00:00.000Z");
const agentId = `agt_${"c".repeat(24)}`;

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

/** The line of one call that writes `paths`, judged against `delivered`. */
function line(
  rules: readonly KnowledgeRuleProfile[],
  delivered: Record<string, string>,
  paths = ["apps/a.ts"],
  at = now,
): TurnWriteLine {
  return checkedWriteLine({
    rules,
    triggers: [{ kind: "write", paths }],
    delivered,
    version: 7,
    adapter: "claude",
    providerSessionId: "session-1",
    agentId: null,
    now: at,
  })!;
}

const turnFiles = async (root: string) =>
  readdir(resolve(root, ".lervo/state/terminal-integration/knowledge-delivery/turns")).catch(
    () => [],
  );

const endTurn = (root: string) =>
  endTurnRuleChecksAtStop({
    workingDirectory: root,
    provider: "claude",
    providerSessionId: "session-1",
    now: new Date(),
  });

/** Edits `apps/a.ts` until the hook lets the write run (ADR-0729 holds it until rules arrive). */
async function editUntilAllowed(root: string) {
  const edit = () =>
    tool(root, "Edit", { file_path: resolve(root, "apps/a.ts"), old_string: "x", new_string: "y" });
  let answer = await edit();
  for (
    let retry = 0;
    answer.hookSpecificOutput?.permissionDecision === "deny" && retry < 5;
    retry++
  )
    answer = await edit();
  expect(answer.hookSpecificOutput?.permissionDecision).not.toBe("deny");
}

describe("which owner rules a turn's writes were checked against (pli_c15a8772)", () => {
  it("counts a rule as held only when the session held its current full text before the call", () => {
    const held = rule("a");
    const older = rule("c");
    const named = rule("d");
    const titled = rule("e", { weight: "reference" });
    const delivered = {
      [held.ruleId]: held.contentHash,
      [older.ruleId]: "sha256:old",
      [named.ruleId]: `named:${named.contentHash}`,
      [titled.ruleId]: titled.contentHash,
    };
    expect(turnRuleState(held, delivered)).toBe("held");
    expect(turnRuleState(rule("b"), delivered)).toBe("not_received");
    expect(turnRuleState(older, delivered)).toBe("older_text");
    // A rule replaced in part since keeps its text, and the session still holds it as it was.
    const partly = {
      ...held,
      replacedParts: [{ by: "rule_later", sentences: ["Body."], checkRef: "sha256:c" }],
    };
    expect(turnRuleState(partly, delivered)).toBe("older_text");
    const given = { [held.ruleId]: knowledgeRuleDeliveredToken(partly) };
    expect(turnRuleState(partly, given)).toBe("held");
    expect(turnRuleState(named, delivered)).toBe("title_only");
    expect(turnRuleState(titled, delivered)).toBe("title_only");
    // A rule named by ID when its text was older was still only named, never held in full.
    expect(turnRuleState(named, { [named.ruleId]: "named:sha256:old" })).toBe("title_only");
  });

  it("leaves out rules for every action, rules for other paths, retired rules, and reads", () => {
    const everywhere = rule("a", { scope: { paths: [], roles: [], phases: [], actions: [] } });
    const elsewhere = rule("b", {
      scope: { paths: ["docs/**"], roles: [], phases: [], actions: [] },
    });
    const retired = rule("c", { state: "retired" });
    expect(line([everywhere, elsewhere, retired], {})).toMatchObject({ rules: {} });
    // A narrower rule every session holds for its words is still recorded where its scope selects it.
    const words = rule("e", {
      enforcement: {
        basedOn: "sha256:r",
        points: [{ point: "turn_words", check: "what an answer says" }],
        none: null,
        noMechanism: [],
        by: "lervo",
        evidenceRefs: [],
        decidedAt: "2026-12-27T00:00:00.000Z",
      },
    });
    expect(line([words], {})).toMatchObject({ rules: { [words.ruleId]: "not_received" } });
    expect(
      checkedWriteLine({
        rules: [rule("d")],
        triggers: [{ kind: "read", paths: ["apps/a.ts"] }],
        delivered: {},
        version: 1,
        adapter: "claude",
        providerSessionId: "session-1",
        agentId: null,
        now,
      }),
    ).toBeNull();
  });

  it("checks the rules for editing a possible write selects, but counts none of its paths written (ADR-0860)", () => {
    // The path rule that names no action is not selected: a possible write may write nothing.
    const path = rule("c");
    const scoped = rule("a", {
      scope: { paths: ["apps/**"], roles: [], phases: [], actions: ["edit"] },
    });
    const edits = rule("b", { scope: { paths: [], roles: [], phases: [], actions: ["edit"] } });
    expect(
      checkedWriteLine({
        rules: [path, scoped, edits],
        triggers: [{ kind: "write", paths: ["apps/a.ts"], possible: true }],
        delivered: { [edits.ruleId]: edits.contentHash },
        version: 1,
        adapter: "claude",
        providerSessionId: "session-1",
        agentId: null,
        now,
      }),
    ).toMatchObject({
      paths: [],
      rules: { [scoped.ruleId]: "not_received", [edits.ruleId]: "held" },
    });
  });

  it("keeps a rule missing for the turn once any write ran without it, with its first reason", () => {
    const scoped = rule("a");
    const later = new Date(now.getTime() + 1000);
    const held = line(
      [scoped],
      { [scoped.ruleId]: scoped.contentHash },
      ["apps/b.ts", "apps/a.ts"],
      later,
    );
    const lines: TurnWriteLine[] = [
      line([scoped], {}),
      { ...held, agentId },
      uncheckedWriteLine({
        calls: [{ kind: "write" }, { kind: "read" }],
        adapter: "claude",
        providerSessionId: "session-1",
        now: later,
      })!,
    ];
    const record = endedTurnRecord(
      lines.map((entry) => parseTurnWriteLine(JSON.stringify(entry))!),
      "stop",
    );
    expect(record).toMatchObject({
      agentId,
      adapter: "claude",
      endedBy: "stop",
      version: 7,
      writtenPaths: 2,
      uncheckedWrites: 1,
      heldRuleIds: [],
      missingRules: [{ itemId: scoped.ruleId, reason: "not_received" }],
      uncountedRules: 0,
    });
    expect(JSON.stringify(record)).not.toContain("apps/");
    expect(JSON.stringify(record)).not.toContain("session-1");
    expect(endedTurnRecord([], "stop")).toBeNull();
    expect(parseTurnWriteLine('{"at":"x"}')).toBeNull();
    expect(parseTurnWriteLine("{not json")).toBeNull();
  });

  it("counts the distinct rules beyond what one record names", () => {
    const many = Array.from({ length: MAXIMUM_TURN_RULES + 2 }, (_, index) =>
      rule("a", { ruleId: `rule_${index.toString(16).padStart(24, "0")}` }),
    );
    const record = endedTurnRecord([line(many, {}), line(many, {})], "next_prompt");
    expect(record!.missingRules).toHaveLength(MAXIMUM_TURN_RULES);
    expect(record!.uncountedRules).toBe(2);
  });

  it("records the rules a written path selected after Stop once the writer selects 23", async () => {
    const root = await repository(23);
    await editUntilAllowed(root);
    await endTurn(root);
    expect(await listEndedTurns(root)).toHaveLength(1);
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
    // The rule for every action is not one the path's scope selects.
    expect(JSON.stringify(recorded)).not.toContain(required);
    expect(await turnFiles(root)).toEqual([]);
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
    await endTurn(root);
    await observeTerminalKnowledgeDeliveries(root, now);
    expect(await storeEvents(root, "knowledge.turn.rules_checked")).toEqual([
      expect.objectContaining({
        heldRuleIds: [],
        missingRules: [{ itemId: reference, reason: "not_received" }],
      }),
    ]);
  });

  it("counts what a commit would take as no write of that call (ADR-1074)", async () => {
    const root = await repository(24);
    await writeFile(resolve(root, "apps/a.ts"), "export const changed = 1;\n");
    let answer = await tool(root, "Bash", { command: "git commit -am 'feat: x'" });
    for (let call = 0; call < 5 && answer.hookSpecificOutput?.permissionDecision === "deny"; call++)
      answer = await tool(root, "Bash", { command: "git commit -am 'feat: x'" });
    expect(answer.hookSpecificOutput?.permissionDecision).not.toBe("deny");
    expect(await turnFiles(root)).toEqual([]);
  });

  it("keeps the next turn's write when the observer records the ended turn at the same time", async () => {
    const root = await repository(23);
    await editUntilAllowed(root);
    await endTurn(root);
    // The next turn writes without the rule while the observer records the turn before it.
    const missing = rule("b");
    await Promise.all([
      observeTerminalKnowledgeDeliveries(root, now),
      appendTurnWriteLine(root, "claude", "session-1", line([missing], {})),
    ]);
    await endTurn(root);
    await observeTerminalKnowledgeDeliveries(root, now);
    const recorded = await storeEvents(root, "knowledge.turn.rules_checked");
    expect(recorded).toHaveLength(2);
    expect(recorded[0]).toMatchObject({ heldRuleIds: [pathRule], missingRules: [] });
    expect(recorded[1]).toMatchObject({
      heldRuleIds: [],
      missingRules: [{ itemId: missing.ruleId, reason: "not_received" }],
    });
  });

  it("keeps an unchecked write when the hook's delivery writes the session after its deadline", async () => {
    const root = await repository(23);
    const calls = [{ kind: "write", paths: [resolve(root, "apps/a.ts")] }] as const;
    let counted: Promise<void> = Promise.resolve();
    await deliverTerminalKnowledge({
      evidenceRoot: root,
      executionRoot: root,
      provider: "claude",
      providerSessionId: "session-1",
      calls,
      characterLimit: 1500,
      occasion: "late",
      agentId: null,
      deadlineMs: Number.POSITIVE_INFINITY,
      now,
      // Right after the delivery read the session, the hook gives up and counts the write; the
      // delivery then writes the session it read, as a first pre-tool call does.
      session: (current) => {
        counted = countUncheckedWrites({
          workingDirectory: root,
          provider: "claude",
          providerSessionId: "session-1",
          calls,
          now,
        });
        return { ...current, preToolHookObservedAt: now.toISOString() };
      },
      enforcement: {
        agent: { status: "none" },
        versionVerification: "verified",
        answering: () => false,
        checkId: (action) => providerCheckId("session-1", now.toISOString(), action),
      },
    });
    await counted;
    expect(
      (await readTerminalKnowledgeSession(root, "claude", "session-1")).preToolHookObservedAt,
    ).toBe(now.toISOString());
    await endTurn(root);
    await observeTerminalKnowledgeDeliveries(root, now);
    expect(await storeEvents(root, "knowledge.turn.rules_checked")).toEqual([
      expect.objectContaining({ uncheckedWrites: 1, writtenPaths: 0, heldRuleIds: [] }),
    ]);
  });

  it("ends the turns of sessions that never come back, so turn files stay bounded and recorded", async () => {
    const root = await repository(23);
    // 260 sessions each write once and never send a Stop or another prompt.
    for (let index = 0; index < 260; index++)
      await appendTurnWriteLine(root, "claude", `gone-${index}`, {
        ...line([rule("a")], {}),
        sessionDigest: sha256(`gone-${index}`),
      });
    const files = await turnFiles(root);
    const running = files.filter((name) => name.startsWith("running-"));
    const ended = files.filter((name) => name.startsWith("ended-"));
    expect(running).toHaveLength(MAXIMUM_RUNNING_TURNS);
    expect(ended).toHaveLength(MAXIMUM_ENDED_TURNS);
    expect(ended.every((name) => name.endsWith("-abandoned.jsonl"))).toBe(true);
    // The newest session's turn keeps running.
    expect(running).toContain(`running-${knowledgeSessionKey("claude", "gone-259")}.jsonl`);
    await observeTerminalKnowledgeDeliveries(root, now);
    const recorded = await storeEvents(root, "knowledge.turn.rules_checked");
    expect(recorded).toHaveLength(MAXIMUM_ENDED_TURNS);
    expect(recorded.every((event) => event.endedBy === "abandoned")).toBe(true);
  }, 60_000);

  it("removes ended turns unrecorded while the writer is below 23", async () => {
    const root = await repository(22);
    await appendTurnWriteLine(root, "claude", "session-1", line([rule("a")], {}));
    await endTurn(root);
    await observeTerminalKnowledgeDeliveries(root, now);
    expect(await storeEvents(root, "knowledge.turn.rules_checked")).toEqual([]);
    expect(await turnFiles(root)).toEqual([]);
  });

  it("ends a turn whose Stop never ran at the next prompt", async () => {
    const root = await repository(23);
    await writeTerminalKnowledgeSession(
      root,
      "claude",
      "session-1",
      {
        ...EMPTY_TERMINAL_KNOWLEDGE_SESSION,
        preToolHookObservedAt: now.toISOString(),
        writtenPaths: ["apps/a.ts"],
      },
      new Date(),
    );
    await appendTurnWriteLine(root, "claude", "session-1", line([rule("a")], {}));
    await promptKnowledge({
      characterLimit: async () => null,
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
    const ended = await listEndedTurns(root);
    expect(ended).toHaveLength(1);
    expect(ended[0]).toMatch(/-next_prompt\.jsonl$/u);
  });
});
