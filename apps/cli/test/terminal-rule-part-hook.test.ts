// ADR-0719: a session start's part handlers deliver every owner rule that applies to every action
// in full from the set built beside the store, with the store slow or down, and record each miss.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { knowledgeStoreDirectoryOf, openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  REPOSITORY_RULE_PART_HANDLERS,
  REPOSITORY_RULE_SET_SCHEMA_VERSION,
  withPolicyKnowledgeAuthority,
} from "@lervo/repository-knowledge";
import {
  applyKnowledgeStoreMigration,
  planKnowledgeStoreMigration,
  readRepositoryRuleSetFile,
  repositoryRuleSetPath,
  writeOwnerKnowledgeRule,
  type RepositoryRuleSetFile,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { repositoryRuleSetMissedAttentionItems } from "../src/repository-rule-set-attention.js";
import { readRepositoryRuleSetMisses } from "../src/repository-rule-set-misses.js";
import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { loadRepositoryRuleSet } from "../src/terminal-repository-rule-set.js";
import { repositoryRulePart } from "../src/terminal-rule-part-hook.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { FakeForge, git, ruleId, rulePath, storeRepository } from "./knowledge-store-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-rule-part-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A checkout whose rule moved to the store and whose cleanup merged. */
async function moved(): Promise<string> {
  const root = await storeRepository(roots);
  const storage = await openKnowledgeStoreStorage(root);
  try {
    const context = {
      repositoryRoot: root,
      evidenceRoot: root,
      storage,
      forge: new FakeForge(),
      restoreReady: true,
      proposalOfferingReady: true,
    };
    const { plan } = await planKnowledgeStoreMigration(context, { record: true });
    await applyKnowledgeStoreMigration(context, { planId: plan.planId });
  } finally {
    await storage.close();
  }
  const policy = join(root, ".lervo/knowledge/policy.yaml");
  await writeFile(policy, withPolicyKnowledgeAuthority(await readFile(policy, "utf8"), "store"));
  git(root, "rm", "--quiet", rulePath);
  git(root, "commit", "--quiet", "-am", "chore: move Lervo knowledge to the Lervo store");
  return root;
}

async function part(root: string, index: number): Promise<string | null> {
  const stdout: string[] = [];
  const input = JSON.stringify({
    hook_event_name: "SessionStart",
    session_id: "session-1",
    source: "startup",
  });
  expect(
    await runTerminalHookCommand(
      ["--provider", "claude", "--contract", "2", "--rule-part", String(index)],
      {
        cwd: root,
        stdin: async () => input,
        stdout: (message) => stdout.push(message),
        stderr: () => undefined,
      },
      { createTerminalStageObservation: () => new DisabledTerminalStageObservation() },
    ),
  ).toBe(0);
  const text = stdout.join("");
  if (text === "") return null;
  const answer = JSON.parse(text) as {
    hookSpecificOutput?: { hookEventName: string; additionalContext: string };
  };
  return answer.hookSpecificOutput?.additionalContext ?? null;
}

function set(rules: number): RepositoryRuleSetFile {
  return {
    schemaVersion: REPOSITORY_RULE_SET_SCHEMA_VERSION,
    authority: "store",
    emptyHost: false,
    version: 9,
    seq: 1,
    ruleSetDigest: "sha256:rules",
    deliverySetDigest: "sha256:delivery",
    builtAt: "2026-12-04T00:00:00.000Z",
    unreadable: [],
    rules: Array.from({ length: rules }, (_, index) => ({
      ruleId: `rule_${String(index).padStart(24, "0")}`,
      contentHash: `sha256:${index}`,
      block: `Owner rule rule_${String(index).padStart(24, "0")}:\n# Rule ${index}\n\n${"x".repeat(1500)}`,
    })),
  };
}

const everyPart = Array.from({ length: REPOSITORY_RULE_PART_HANDLERS }, (_, index) => index + 1);

describe("rule part handlers (ADR-0719)", () => {
  it("delivers the store's rules in full from a session start, and builds the set once", async () => {
    const root = await moved();
    const context = await part(root, 1);
    expect(context).toContain(`Owner rule ${ruleId}:`);
    expect(context).toContain("Reply in two sentences.");
    expect(context).toContain("(part 1 of 1)");
    expect(context).not.toContain("not shown for space");
    // The set is beside the store, built once; a second start reads it and records no miss.
    const directory = await knowledgeStoreDirectoryOf(root);
    const built = await readRepositoryRuleSetFile(directory);
    expect(built.status).toBe("read");
    const before = await readRepositoryRuleSetMisses(root, new Date());
    expect(await part(root, 1)).toBe(context);
    expect(await readRepositoryRuleSetMisses(root, new Date())).toEqual(before);
    // A later part has nothing to carry.
    expect(await part(root, 2)).toBeNull();
  });

  it("rebuilds the set when the owner states a rule, so the next start reads it with no miss", async () => {
    const root = await moved();
    expect(await part(root, 1)).not.toContain("Answer in Korean");
    const before = await readRepositoryRuleSetMisses(root, new Date());
    const added = `rule_${"d".repeat(24)}`;
    const storage = await openKnowledgeStoreStorage(root);
    try {
      await writeOwnerKnowledgeRule(storage, {
        statementId: "statement-1",
        ruleId: added,
        text: `---\nlervo:\n  durableInstruction:\n    schemaVersion: 1\n    ruleId: ${added}\n    authority: explicit_user\n---\n\n# Room messages are in Korean\n\nAnswer in Korean in the room.\n`,
        supersedes: [],
      });
    } finally {
      await storage.close();
    }
    const built = await readRepositoryRuleSetFile(await knowledgeStoreDirectoryOf(root));
    expect(built.status === "read" && built.set.rules.map((rule) => rule.ruleId)).toEqual([
      ruleId,
      added,
    ]);
    const context = await part(root, 1);
    expect(context).toContain("Answer in Korean in the room.");
    expect(context).toContain("Reply in two sentences.");
    expect(await readRepositoryRuleSetMisses(root, new Date())).toEqual(before);
  });

  it("rebuilds a missing set in process, delivers all of it, and records the miss", async () => {
    const root = await moved();
    const directory = await knowledgeStoreDirectoryOf(root);
    await rm(repositoryRuleSetPath(directory), { force: true });
    const context = await part(root, 1);
    expect(context).toContain("Reply in two sentences.");
    expect((await readRepositoryRuleSetFile(directory)).status).toBe("read");
    const misses = await readRepositoryRuleSetMisses(root, new Date());
    expect(misses.at(-1)).toMatchObject({ reason: "missing", hook: "SessionStart" });
  });

  it("delivers the whole set when the store answers slowly: no deadline drops it", async () => {
    const root = await moved();
    const directory = await knowledgeStoreDirectoryOf(root);
    await rm(repositoryRuleSetPath(directory), { force: true });
    const loaded = await loadRepositoryRuleSet(
      { evidenceRoot: root, executionRoot: root, hook: "SessionStart", now: new Date() },
      {
        storeDirectory: knowledgeStoreDirectoryOf,
        openStore: async (evidenceRoot) => {
          await new Promise((done) => setTimeout(done, 400));
          return openKnowledgeStoreStorage(evidenceRoot);
        },
      },
    );
    expect(loaded.set?.rules.map((rule) => rule.ruleId)).toEqual([ruleId]);
    expect(loaded.miss).toBe("missing");
  });

  it("with the store down, delivers the built set and says it was unchecked", async () => {
    const directory = await mkdtemp(resolve(tmpdir(), "lervo-rule-part-down-"));
    roots.push(directory);
    const built = set(10);
    await mkdir(join(directory, "delivery"), { recursive: true });
    await writeFile(repositoryRuleSetPath(directory), JSON.stringify(built));
    const evidenceRoot = await mkdtemp(resolve(tmpdir(), "lervo-rule-part-evidence-"));
    roots.push(evidenceRoot);
    const down = {
      storeDirectory: async () => directory,
      openStore: () => Promise.reject(new Error("store unavailable")),
    };
    const loaded = await loadRepositoryRuleSet(
      { evidenceRoot, executionRoot: evidenceRoot, hook: "SessionStart", now: new Date() },
      down,
    );
    expect(loaded).toEqual({ set: built, miss: "unchecked" });
    expect((await readRepositoryRuleSetMisses(evidenceRoot, new Date())).at(-1)?.reason).toBe(
      "unchecked",
    );
    // Every rule comes, across whole parts, and the first part says the set was unchecked.
    const parts = everyPart.map((index) => repositoryRulePart(loaded, index, 9000).text);
    const carried = parts.filter((text) => text !== null).join("\n\n");
    for (const rule of built.rules) expect(carried).toContain(rule.block);
    expect(parts[0]).toContain("Lervo could not check these rules against its store");
    for (const text of parts) if (text !== null) expect(text.length).toBeLessThanOrEqual(9000);
    // With no built set and no store, nothing is passed off as delivered.
    await rm(repositoryRuleSetPath(directory));
    const none = await loadRepositoryRuleSet(
      { evidenceRoot, executionRoot: evidenceRoot, hook: "SessionStart", now: new Date() },
      down,
    );
    expect(none).toEqual({ set: null, miss: "unbuildable" });
    expect(repositoryRulePart(none, 1, 9000).text).toContain(
      "Lervo could not deliver the owner rules that apply to every action (unbuildable)",
    );
    expect(repositoryRulePart(none, 2, 9000).text).toBeNull();
  });

  it("shows the last day's misses as one attention item that asks nothing of the owner", () => {
    expect(repositoryRuleSetMissedAttentionItems([])).toEqual([]);
    const [item] = repositoryRuleSetMissedAttentionItems([
      { at: "2026-12-04T01:00:00.000Z", reason: "stale", hook: "SessionStart" },
      { at: "2026-12-04T02:00:00.000Z", reason: "unbuildable", hook: "SessionStart" },
    ]);
    expect(item).toMatchObject({
      kind: "repository_rule_set_missed",
      count: 2,
      firstAt: "2026-12-04T01:00:00.000Z",
      since: "2026-12-04T02:00:00.000Z",
      reasons: { stale: 1, unbuildable: 1 },
      requiresUserAction: false,
      blocking: false,
    });
    expect(item!.instruction).toContain("1 session start delivered none");
  });

  it("names a rule too long for one hook answer in part 1 instead of sending a preview", () => {
    const built = set(3);
    built.rules[1] = {
      ...built.rules[1]!,
      block: `Owner rule ${built.rules[1]!.ruleId}:\n${"q".repeat(12_000)}`,
    };
    const loaded = { set: built, miss: null };
    const parts = everyPart.map((index) => repositoryRulePart(loaded, index, 9000));
    for (const { text } of parts) if (text !== null) expect(text.length).toBeLessThanOrEqual(9000);
    expect(parts[0]!.text).toContain(`too long for one hook answer`);
    expect(parts[0]!.text).toContain(built.rules[1]!.ruleId);
    expect(parts.flatMap((entry) => entry.rules)).toContainEqual({
      ruleId: built.rules[1]!.ruleId,
      contentHash: built.rules[1]!.contentHash,
      named: true,
    });
    expect(parts.map((entry) => entry.text ?? "").join("")).not.toContain("q".repeat(12_000));
  });

  it("says when the set needs more parts than the start has handlers", () => {
    const loaded = { set: set(6 * REPOSITORY_RULE_PART_HANDLERS), miss: null };
    const last = repositoryRulePart(loaded, REPOSITORY_RULE_PART_HANDLERS, 9000).text;
    expect(last).toMatch(
      /\d+ more parts? of these rules come in full with your next tool calls, or before the act they cover/u,
    );
  });
});
