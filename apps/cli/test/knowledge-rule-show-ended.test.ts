import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256, type KnowledgeRuleChangeRequest } from "@lervo/repository-knowledge";
import { changeKnowledgeRule } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runKnowledgeRules } from "../src/knowledge-store-command.js";
import {
  migrateRulesToStore,
  storeCommandIo,
  storeCommandRepository,
} from "./knowledge-store-command-fixture.js";

const roots: string[] = [];
let stateDirectory = "";
beforeEach(async () => {
  stateDirectory = await mkdtemp(resolve(tmpdir(), "lervo-ended-rule-state-"));
  roots.push(stateDirectory);
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", stateDirectory);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ruleId = `rule_${"a".repeat(24)}`;
const successor = `rule_${"f".repeat(24)}`;
const text = "# Use Korean\n\nAnswer in Korean.\n";

/** What `rules show` prints for the rule after the change, or while it is as it was stated. */
async function shown(request?: KnowledgeRuleChangeRequest): Promise<string> {
  const root = await storeCommandRepository(roots, text);
  await migrateRulesToStore(
    root,
    new Map([
      [ruleId, text],
      [successor, "# Use English\n\nAnswer in English.\n"],
    ]),
    stateDirectory,
  );
  if (request !== undefined) {
    const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
    try {
      await changeKnowledgeRule(storage, { ruleId, request });
    } finally {
      await storage.close();
    }
  }
  const io = storeCommandIo(root);
  expect(await runKnowledgeRules(["show", ruleId], io.value), io.stderr.join("")).toBe(0);
  return io.stdout.join("");
}

describe("lervo knowledge rules show, on a rule out of force", () => {
  it.each<[string, KnowledgeRuleChangeRequest, string]>([
    [
      "names the rule that replaced it",
      {
        kind: "state",
        toState: "superseded",
        reason: "newer_statement",
        by: "lervo",
        supersededBy: successor,
        evidenceRefs: [sha256("the owner's later words")],
      },
      `Not in force: ${successor} replaced it; read that one with \`lervo knowledge rules show ${successor}\`.`,
    ],
    [
      "says that the owner ended it",
      { kind: "state", toState: "retired", reason: "owner_said", by: "owner", evidenceRefs: [] },
      "Not in force: the owner ended it.",
    ],
    [
      "says that what it applied to is gone",
      {
        kind: "state",
        toState: "retired",
        reason: "scope_gone",
        by: "lervo",
        evidenceRefs: ["evt_scopegone01"],
      },
      "Not in force: what it applied to is gone.",
    ],
    [
      "says that what it asks for has ended",
      {
        kind: "state",
        toState: "retired",
        reason: "ended",
        by: "lervo",
        evidenceRefs: [sha256("the check that agreed")],
      },
      "Not in force: what it asks for has ended.",
    ],
  ])("%s", async (_, request, reason) => {
    expect(await shown(request)).toBe(
      `${text}--- Ended ---\n${reason}\nLervo no longer delivers it. Bring it back with \`lervo knowledge rules restore ${ruleId}\`.\n--- Who said it (kept on this Mac only) ---\nNot confirmed: this Mac keeps no source for this rule.\n`,
    );
  });

  it.each<[string, KnowledgeRuleChangeRequest | undefined]>([
    ["active", undefined],
    [
      "dormant",
      {
        kind: "state",
        toState: "dormant",
        reason: "scope_unmatched",
        by: "lervo",
        evidenceRefs: ["evt_lastmatch01"],
      },
    ],
  ])("keeps saying that an %s rule stays in force", async (_, request) => {
    const output = await shown(request);
    expect(output).toContain("--- Where it applies ---");
    expect(output).toContain("It stays in force;");
    expect(output).not.toContain("--- Ended ---");
  });
});
