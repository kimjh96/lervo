// Retiring an owner rule once the knowledge store holds the rules (rule lifecycle, `retired`):
// there is no rule file to delete, so the store marks the rule retired on the owner's words.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  applyKnowledgeStoreMigration,
  planKnowledgeStoreMigration,
  readDeliverableKnowledgeRules,
  recordOwnerTurn,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, expect, it } from "vitest";

import { runCli } from "../src/main.js";
import { FakeForge, git, ruleId, storeRepository } from "./knowledge-store-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-retire-store-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A repository whose owner rule moved to the store, with the cleanup merged. */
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
    git(root, "fetch", "--quiet", "origin", `lervo/knowledge-store-cleanup-${plan.planId}`);
    git(root, "merge", "--quiet", "--ff-only", "FETCH_HEAD");
  } finally {
    await storage.close();
  }
  return root;
}

async function rulesInForce(root: string): Promise<string[]> {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return (await readDeliverableKnowledgeRules(storage, root)).rules
      .filter((rule) => rule.state === "active")
      .map((rule) => rule.ruleId);
  } finally {
    await storage.close();
  }
}

const WORDS = "Drop the short replies rule.";

it("retires a stored rule on the owner's words, and keeps it while the check disagrees", async () => {
  const root = await moved();
  expect(await rulesInForce(root)).toEqual([ruleId]);
  await recordOwnerTurn(root, {
    turn: WORDS,
    precedingAgentTurn: null,
    messageId: `msg_${"e".repeat(24)}`,
    now: new Date(),
  });
  const retire = async (verdict: "agree" | "disagree") => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(
      [
        "knowledge",
        "instruction",
        "retire",
        ruleId,
        "--provider",
        "codex",
        "--owner-words",
        WORDS,
        "--json",
      ],
      { cwd: root, stdout: (line) => out.push(line), stderr: (line) => err.push(line) },
      { crossCheckDurableInstruction: async () => ({ verdict, reasonIds: [] }) },
    );
    return { code, out: out.join(""), err: err.join("") };
  };
  expect((await retire("disagree")).out).toContain("cross_check_disagreed");
  expect(await rulesInForce(root)).toEqual([ruleId]);
  const retired = await retire("agree");
  expect(retired.code, retired.err + retired.out).toBe(0);
  expect(JSON.parse(retired.out)).toMatchObject({ status: "retired", ruleId });
  expect(await rulesInForce(root)).toEqual([]);
  // The rule list no longer shows it, and retiring it again finds nothing in force.
  const listed: string[] = [];
  expect(
    await runCli(["knowledge", "rules", "--json"], {
      cwd: root,
      stdout: (line) => listed.push(line),
      stderr: () => undefined,
    }),
  ).toBe(0);
  expect(JSON.parse(listed.join("")).rules).toEqual([]);
  const again = await retire("agree");
  expect(again.code).toBe(1);
  expect(JSON.parse(again.out).error).toMatchObject({ code: "rule_not_in_force" });
});

it("retires a stored rule from a checkout whose policy is from before the move", async () => {
  const root = await moved();
  // A checkout behind its base still has the policy from before the move; the store decides.
  const policy = resolve(root, ".lervo/knowledge/policy.yaml");
  await writeFile(
    policy,
    (await readFile(policy, "utf8")).replace(/^knowledge:\n(?:[ \t]+.*\n?)*/mu, ""),
  );
  await recordOwnerTurn(root, {
    turn: WORDS,
    precedingAgentTurn: null,
    messageId: `msg_${"f".repeat(24)}`,
    now: new Date(),
  });
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(
    [
      "knowledge",
      "instruction",
      "retire",
      ruleId,
      "--provider",
      "codex",
      "--owner-words",
      WORDS,
      "--json",
    ],
    { cwd: root, stdout: (line) => out.push(line), stderr: (line) => err.push(line) },
    { crossCheckDurableInstruction: async () => ({ verdict: "agree", reasonIds: [] }) },
  );
  expect(code, err.join("") + out.join("")).toBe(0);
  expect(JSON.parse(out.join(""))).toMatchObject({ status: "retired", ruleId });
  expect(await rulesInForce(root)).toEqual([]);
});
