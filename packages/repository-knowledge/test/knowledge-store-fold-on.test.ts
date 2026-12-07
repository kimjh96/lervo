import { expect, it } from "vitest";

import { foldKnowledgeStore, foldKnowledgeStoreOnto } from "../src/knowledge-store-fold.js";
import type {
  KnowledgeItemChange,
  KnowledgeStoreEvent,
  KnowledgeStoreLedger,
} from "../src/knowledge-store-ledger.js";

/** A small deterministic generator, so a failing sequence can be run again by its seed. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const hash = (value: number) => `sha256:${value.toString(16).padStart(64, "0")}`;
const at = "2026-12-07T00:00:00.000Z";

/**
 * Every kind of ledger event, drawn from small pools so that sequences repeat requests, replay
 * versions out of order, record the same conflict twice, and move one migration plan back and forth.
 */
function events(seed: number, length: number): KnowledgeStoreEvent[] {
  const next = random(seed);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!;
  const items = ["rule_a", "rule_b", "memory_c", "memory_d", "skill_e"];
  const out: KnowledgeStoreEvent[] = [];
  let published = 0;
  for (let index = 0; index < length; index += 1) {
    const roll = next();
    if (roll < 0.45) {
      // Mostly the next version; sometimes a replay, a gap, or a request already applied.
      const version = next() < 0.85 ? published + 1 : pick([published, published + 2, 1]);
      const changes: KnowledgeItemChange[] = Array.from(
        { length: 1 + Math.floor(next() * 3) },
        () => {
          const removed = next() < 0.2;
          const itemId = pick(items);
          return {
            itemId,
            kind: itemId.startsWith("rule_") ? "owner_rule" : "agent_memory",
            change: removed ? "removed" : "changed",
            contentHash: removed ? null : hash(Math.floor(next() * 1_000)),
          };
        },
      );
      const requestId = `kwr_${(next() < 0.9 ? index : Math.floor(next() * index)).toString(16).padStart(24, "0")}`;
      out.push({
        type: "knowledge.version.published",
        payload: {
          version,
          manifestDigest: hash(0),
          baseVersion: version - 1,
          requestId,
          writer: "local",
          ruleSetDigest: hash(0),
          itemChanges: changes,
          occurredAt: at,
        },
      });
      if (version === published + 1) published = version;
    } else if (roll < 0.6) {
      out.push({
        type: "knowledge.store.conflict.recorded",
        payload: {
          itemId: pick(items),
          publishedVersion: published,
          requestId: pick(["kwr_x", "kwr_y", "kwr_z"]),
          baseVersion: Math.max(published - 1, 0),
          afterRequestIds: [pick(["kwr_p", "kwr_q"])],
          proposedContentHash: next() < 0.3 ? null : hash(7),
          occurredAt: at,
        },
      });
    } else if (roll < 0.7) {
      out.push({
        type: "knowledge.store.conflict.resolved",
        payload: {
          itemId: pick(items),
          chosenContentHash: hash(1),
          discardedContentHash: null,
          version: published,
          occurredAt: at,
        },
      });
    } else if (roll < 0.9) {
      out.push({
        type: "knowledge.delivery.acknowledged",
        payload: {
          sessionDigest: hash(Math.floor(next() * 6)),
          agentId: pick(["agt_one", "agt_two"]),
          version: published,
          ruleSetDigest: hash(2),
          appliedRuleIds: [pick(items)],
          occurredAt: at,
        },
      });
    } else {
      out.push({
        type: "knowledge.migration.recorded",
        payload: {
          repositoryId: pick(["prj_one", "prj_two"]),
          planId: pick(["kmp_one", "kmp_two"]),
          phase: pick(["planned", "applied", "verified", "restored"] as const),
          itemCount: 3,
          planDigest: hash(3),
          storeVersion: published,
          ...(next() < 0.5 ? {} : { checks: [{ checkId: "links", result: "passed" as const }] }),
          occurredAt: at,
        },
      });
    }
  }
  return out;
}

/** A deep copy that keeps maps as maps, to compare a ledger with itself before a later fold. */
const snapshot = (ledger: KnowledgeStoreLedger): KnowledgeStoreLedger => structuredClone(ledger);

// The store folds a read on from its last fold (pli_1592bd40). That is right only if folding the
// events in pieces gives the ledger one fold of them all gives, and if a piece never changes the
// ledger it continues: the store handed that ledger to readers that may still hold it.
it("folds events in pieces to the ledger one fold of them all gives, and leaves each piece as it was", () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const all = events(seed, 60);
    const whole = foldKnowledgeStore(all);
    const next = random(seed * 7919);
    const first = Math.floor(next() * all.length);
    const second = first + Math.floor(next() * (all.length - first));
    const head = foldKnowledgeStore(all.slice(0, first));
    const headBefore = snapshot(head);
    const middle = foldKnowledgeStoreOnto(head, all.slice(first, second));
    const middleBefore = snapshot(middle);
    const end = foldKnowledgeStoreOnto(middle, all.slice(second));
    expect(end, `seed ${seed}`).toEqual(whole);
    expect(head, `seed ${seed}`).toEqual(headBefore);
    expect(middle, `seed ${seed}`).toEqual(middleBefore);
  }
});

it("folds one event at a time to the same ledger", () => {
  for (let seed = 301; seed <= 340; seed += 1) {
    const all = events(seed, 80);
    let ledger = foldKnowledgeStore([]);
    const kept: [KnowledgeStoreLedger, KnowledgeStoreLedger][] = [];
    for (const event of all) {
      kept.push([ledger, snapshot(ledger)]);
      ledger = foldKnowledgeStoreOnto(ledger, [event]);
    }
    expect(ledger, `seed ${seed}`).toEqual(foldKnowledgeStore(all));
    for (const [held, before] of kept) expect(held, `seed ${seed}`).toEqual(before);
  }
});

it("returns the ledger itself when no event follows, and shares no collection between two empty folds", () => {
  const ledger = foldKnowledgeStore(events(5, 20));
  expect(foldKnowledgeStoreOnto(ledger, [])).toBe(ledger);
  expect(foldKnowledgeStore([]).items).not.toBe(foldKnowledgeStore([]).items);
});
