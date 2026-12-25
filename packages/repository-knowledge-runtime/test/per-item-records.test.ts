// Nari's review of pli_3f687473: a record with an entry per owner rule passes the usual 64 KiB
// bound once there are enough rules, and one that refuses its writes repeats its provider calls.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { lervoRelativePaths } from "@lervo/project";
import { expect, it, onTestFinished } from "vitest";

import {
  INSTRUCTION_CAPTURE_ROOT,
  MAXIMUM_PRIVATE_RECORD_BYTES,
} from "../src/instruction-capture-private-file.js";
import {
  readKnowledgeRuleEnforcementState,
  writeKnowledgeRuleEnforcementEntry,
} from "../src/knowledge-rule-enforcement-attempts.js";
import {
  markKnowledgeRuleTextForPlacement,
  readKnowledgeRuleScopeState,
  writeKnowledgeRuleScopeChanges,
} from "../src/knowledge-rule-scope-attempts.js";
import { noteOwnerRuleWrites } from "../src/owner-rule-restore.js";

const RULES = 1_000;
const HASH = `sha256:${"c".repeat(64)}`;
const AT = "2026-12-01T00:00:00.000Z";
const ids = Array.from({ length: RULES }, (_, i) => `rule_${i.toString(16).padStart(24, "0")}`);

async function checkout(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-per-item-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

/** The one record a writer left in `directory`, found by looking, so its owner alone names it. */
async function recordIn(root: string, directory: string): Promise<string> {
  const names = (await readdir(resolve(root, directory))).filter((name) => name.endsWith(".json"));
  expect(names).toHaveLength(1);
  return resolve(root, directory, names[0]!);
}

const sizeIn = async (root: string, directory: string) =>
  (await readFile(await recordIn(root, directory))).byteLength;

it("keeps the scope attempts of 1,000 rules, and a mark added to them", async () => {
  const root = await checkout();
  const empty = { attempts: {}, held: {}, placements: {} };
  const attempt = { contentHash: HASH, inputsDigest: HASH, at: AT };
  const attempts = Object.fromEntries(ids.map((id) => [id, attempt]));
  await writeKnowledgeRuleScopeChanges(
    root,
    empty,
    { ...empty, attempts },
    async () => new Set(ids),
  );
  await markKnowledgeRuleTextForPlacement(root, ids[0]!, HASH);
  expect(await sizeIn(root, lervoRelativePaths.knowledgeState)).toBeGreaterThan(
    MAXIMUM_PRIVATE_RECORD_BYTES,
  );
  const state = await readKnowledgeRuleScopeState(root);
  expect(Object.keys(state.attempts)).toHaveLength(RULES);
  expect(state.placements).toEqual({ [ids[0]!]: { contentHash: HASH, calls: 0 } });
});

it("keeps the enforcement attempts of rules past the usual bound", async () => {
  const root = await checkout();
  // One held proposal of some size per rule passes the bound without a thousand locked writes.
  const value = { quote: "x".repeat(4_000) };
  const few = ids.slice(0, 20);
  for (const id of few)
    await writeKnowledgeRuleEnforcementEntry(
      root,
      id,
      {
        attempt: { contentHash: HASH, at: AT },
        held: { contentHash: HASH, value, at: AT },
        waited: undefined,
      },
      new Set(ids),
    );
  expect(await sizeIn(root, lervoRelativePaths.knowledgeState)).toBeGreaterThan(
    MAXIMUM_PRIVATE_RECORD_BYTES,
  );
  const state = await readKnowledgeRuleEnforcementState(root);
  expect(Object.keys(state.attempts)).toEqual(few);
  expect(Object.keys(state.held)).toEqual(few);
});

it("keeps the notes of rules Lervo wrote past the usual bound", async () => {
  const root = await checkout();
  const git = (...args: string[]) => promisify(execFile)("git", ["-C", root, ...args]);
  await git("init", "-q");
  await git(
    ...["-c", "user.name=Owner", "-c", "user.email=o@lervo.invalid"],
    ...["commit", "-q", "--allow-empty", "-m", "fixture"],
  );
  const pathOf = (id: string) => `docs/instructions/generated/${id}.md`;
  const note = { state: "a".repeat(64), commit: "b".repeat(40) };
  // Notes are only added to a watch that began before (ADR-0708), so the test puts one there.
  const file = resolve(root, INSTRUCTION_CAPTURE_ROOT, "owner-rule-watch.json");
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const rules = Object.fromEntries(ids.map((id) => [pathOf(id), [note]]));
  await writeFile(file, JSON.stringify({ schemaVersion: 3, rules }), { mode: 0o600 });
  await noteOwnerRuleWrites(root, [pathOf(ids[0]!)]);
  const kept = JSON.parse(await readFile(file, "utf8")) as { rules: Record<string, unknown[]> };
  expect(Object.keys(kept.rules)).toHaveLength(RULES);
  // The rule's file is in no commit, so its newest note says it is absent.
  expect(kept.rules[pathOf(ids[0]!)]).toEqual([note, expect.objectContaining({ state: "absent" })]);
});
