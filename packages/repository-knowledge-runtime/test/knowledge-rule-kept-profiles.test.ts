import { expect, it } from "vitest";

import { readStoredKnowledgeRule } from "../src/knowledge-store-reads.js";

const hash = (seed: number) => `sha256:${seed.toString(16).padStart(64, "0")}`;
const ruleId = (seed: number) => `rule_${seed.toString(16).padStart(24, "0")}`;
const uri = (seed: number) => `lervo-cas://sha256/${hash(seed).slice("sha256:".length)}`;

/** A fresh handle on a store, as each hook opens one; counts the objects it reads. */
function handle(reads: string[], missing = new Set<string>()) {
  return {
    artifacts: {
      get: async (target: string) => {
        reads.push(target);
        if (missing.has(target)) throw new Error("gone");
        return new TextEncoder().encode(`# Rule ${target.slice(-6)}\n\nKeep it.\n`);
      },
      has: async (target: string) => !missing.has(target),
    },
  } as never;
}

it("derives a rule once for its hashes and still reads its bytes on every call", async () => {
  // Parsing each rule again on every served tool hook was 13.9 of 228 sampled seconds over 160
  // replayed tool calls on 2026-12-18.
  const reads: string[] = [];
  const first = await readStoredKnowledgeRule(handle(reads), ruleId(1), hash(1), null);
  const again = await readStoredKnowledgeRule(handle(reads), ruleId(1), hash(1), null);
  expect(again).toBe(first);
  expect(reads).toEqual([uri(1), uri(1)]);
  expect(Object.isFrozen(first)).toBe(true);
  expect(Object.isFrozen(first!.scope)).toBe(true);
});

it("reads a rule whose text went missing as unreadable after it was derived", async () => {
  const reads: string[] = [];
  expect(await readStoredKnowledgeRule(handle(reads), ruleId(2), hash(2), null)).not.toBeNull();
  const gone = handle(reads, new Set([uri(2)]));
  expect(await readStoredKnowledgeRule(gone, ruleId(2), hash(2), null)).toBeNull();
});

it("derives again for another text, and keeps no rule that could not be read", async () => {
  const reads: string[] = [];
  const first = await readStoredKnowledgeRule(handle(reads), ruleId(3), hash(3), null);
  const other = await readStoredKnowledgeRule(handle(reads), ruleId(3), hash(4), null);
  expect(other).not.toBe(first);
  expect(other?.contentHash).not.toBe(first?.contentHash);
  const missing = handle(reads, new Set([uri(5)]));
  expect(await readStoredKnowledgeRule(missing, ruleId(5), hash(5), null)).toBeNull();
  expect(await readStoredKnowledgeRule(handle(reads), ruleId(5), hash(5), null)).not.toBeNull();
});

it("lets the rule used longest ago go first past 512 rules", async () => {
  const reads: string[] = [];
  const read = (seed: number) =>
    readStoredKnowledgeRule(handle(reads), ruleId(seed), hash(seed), null);
  const oldest = await read(1000);
  const second = await read(1001);
  for (let seed = 1002; seed < 1512; seed += 1) await read(seed);
  expect(await read(1000)).toBe(oldest);
  await read(1512);
  expect(await read(1000)).toBe(oldest);
  expect(await read(1001)).not.toBe(second);
});
