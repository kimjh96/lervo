import { expect, it } from "vitest";

import {
  acknowledgedKnowledgeDigests,
  foldKnowledgeStore,
  knowledgeRuleSetDigest,
  type KnowledgeItemChange,
  type KnowledgeStoreEvent,
  type KnowledgeVersion,
} from "../src/index.js";

// On 2026-12-06 the Mac's store held 631 versions over 2,064 items. Folding copied the whole item
// map once per version, so each fold cost versions times items, and a tool hook's knowledge
// delivery folded four times; under load it ran past its deadline and the drain after it, which
// replaced the context server (pli_ba42d863). These ledgers are larger than the Mac's, and a fold
// whose cost follows the changes finishes them far inside the bound.
const VERSIONS = 15_000;
const BOUND_MILLISECONDS = 500;

const hash = (index: number) => `sha256:${index.toString(16).padStart(64, "0")}`;

function change(index: number): KnowledgeItemChange {
  return {
    itemId: `rule_${index.toString(16).padStart(24, "0")}`,
    kind: "owner_rule",
    change: "added",
    contentHash: hash(index + 1),
  };
}

function version(number: number): KnowledgeVersion {
  return {
    version: number,
    manifestDigest: hash(0),
    baseVersion: number - 1,
    requestId: `kwr_${number.toString(16).padStart(24, "0")}`,
    writer: "local",
    ruleSetDigest: hash(0),
    itemChanges: [change(number)],
    publishedAt: "2026-12-06T00:00:00.000Z",
  };
}

const versions = Array.from({ length: VERSIONS }, (_, index) => version(index + 1));

it("folds a store's versions at a cost that follows its changes, not versions times items", () => {
  const events = versions.map(
    ({ publishedAt, ...rest }): KnowledgeStoreEvent =>
      ({
        type: "knowledge.version.published",
        payload: { ...rest, occurredAt: publishedAt },
      }) as KnowledgeStoreEvent,
  );
  const started = performance.now();
  const ledger = foldKnowledgeStore(events);
  const elapsed = performance.now() - started;
  expect(ledger.items.size).toBe(VERSIONS);
  expect(ledger.versions).toHaveLength(VERSIONS);
  expect(elapsed).toBeLessThan(BOUND_MILLISECONDS);
});

it("restores the rules an acknowledged version held at the same bounded cost", () => {
  const items = versions.map((published) => {
    const { itemId, kind, contentHash } = published.itemChanges[0]!;
    return { itemId, kind, contentHash: contentHash! };
  });
  const started = performance.now();
  const digests = acknowledgedKnowledgeDigests({ versions }, "store", {
    version: VERSIONS,
    ruleSetDigest: knowledgeRuleSetDigest(items),
  });
  const elapsed = performance.now() - started;
  expect(digests?.ruleSetDigest).toBe(knowledgeRuleSetDigest(items));
  expect(elapsed).toBeLessThan(BOUND_MILLISECONDS);
});
