import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  commitmentDeliveryAttentionItems,
  noteCommitmentDeliveryFailures,
  readAllCommitmentDeliveryFailures,
  readCommitmentDeliveryFailures,
} from "../src/commitment-delivery-attention.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const itemId = `memory_${"a".repeat(24)}`;

describe("the owner's record of wakes no session took (ADR-0696)", () => {
  it("keeps one record per source from the first failure, and removes it once all are delivered", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-delivery-failed-"));
    roots.push(root);
    const first = new Date("2026-12-02T00:00:00.000Z");
    const later = new Date("2026-12-02T00:15:00.000Z");
    expect(await noteCommitmentDeliveryFailures(root, "captured_wake", [itemId], first)).toBe(true);
    expect(await noteCommitmentDeliveryFailures(root, "captured_wake", [itemId], later)).toBe(true);
    expect(await noteCommitmentDeliveryFailures(root, "event_resume", [itemId], later)).toBe(true);
    expect(await readCommitmentDeliveryFailures(root, "captured_wake")).toEqual({
      source: "captured_wake",
      commitmentIds: [itemId],
      since: first.toISOString(),
      lastAt: later.toISOString(),
    });
    const found = await readAllCommitmentDeliveryFailures(root);
    expect(commitmentDeliveryAttentionItems(found)).toEqual([
      expect.objectContaining({
        kind: "commitment_delivery_failed",
        itemId: "commitment_delivery_failed_captured_wake",
        state: "action_required",
        reason: "delivery_failed",
        source: "captured_wake",
        commitmentIds: [itemId],
        since: first.toISOString(),
        requiresUserAction: true,
        blocking: false,
      }),
      expect.objectContaining({ source: "event_resume", since: later.toISOString() }),
    ]);
    expect(await noteCommitmentDeliveryFailures(root, "captured_wake", [], later)).toBe(true);
    expect(await readCommitmentDeliveryFailures(root, "captured_wake")).toBeNull();
    expect(await readAllCommitmentDeliveryFailures(root)).toHaveLength(1);
    expect(commitmentDeliveryAttentionItems(null)).toEqual([]);
  });
});
