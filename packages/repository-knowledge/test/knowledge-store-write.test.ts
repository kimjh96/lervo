import { describe, expect, it } from "vitest";

import {
  decideKnowledgeWrite,
  EMPTY_KNOWLEDGE_MANIFEST_DIGEST,
  foldKnowledgeStore,
  knowledgeRuleSetDigest,
  type KnowledgeItemKind,
  type KnowledgeStoreEvent,
  type KnowledgeWriteRequest,
} from "../src/index.js";

const hash = (letter: string) => `sha256:${letter.repeat(64)}`;
const at = "2026-11-30T08:00:00.000Z";

function request(
  requestId: string,
  baseVersion: number,
  changes: [string, KnowledgeItemKind, string | null][],
  options: Partial<KnowledgeWriteRequest> = {},
): KnowledgeWriteRequest {
  return {
    requestId,
    origin: "owner",
    baseVersion,
    afterRequestIds: [],
    changes: changes.map(([itemId, kind, contentHash]) => ({ itemId, kind, contentHash })),
    ...options,
  };
}

/** Folds the events, then publishes each request the way the store would. */
function publish(events: KnowledgeStoreEvent[], ...requests: KnowledgeWriteRequest[]) {
  for (const next of requests) {
    const decision = decideKnowledgeWrite(foldKnowledgeStore(events), next, "hub");
    if (decision.outcome !== "publish")
      throw new Error(`expected publish, got ${decision.outcome}`);
    events.push({
      type: "knowledge.version.published",
      payload: {
        version: decision.version,
        manifestDigest: decision.manifestDigest,
        baseVersion: decision.baseVersion,
        requestId: next.requestId,
        writer: decision.writer,
        ruleSetDigest: decision.ruleSetDigest,
        itemChanges: decision.itemChanges,
        occurredAt: at,
      },
    });
  }
  return foldKnowledgeStore(events);
}

describe("knowledge store fold", () => {
  it("starts empty at version 0", () => {
    const ledger = foldKnowledgeStore([]);
    expect(ledger.version).toBe(0);
    expect(ledger.manifestDigest).toBe(EMPTY_KNOWLEDGE_MANIFEST_DIGEST);
    expect(ledger.items.size).toBe(0);
  });

  it("ignores a replayed version and keeps versions dense", () => {
    const events: KnowledgeStoreEvent[] = [];
    const ledger = publish(events, request("req_a", 0, [["rule_a", "owner_rule", hash("a")]]));
    events.push(events[0]!);
    expect(foldKnowledgeStore(events).version).toBe(ledger.version);
    expect(ledger.version).toBe(1);
  });

  it("keeps the rule-set digest when only rebuildable items change", () => {
    const events: KnowledgeStoreEvent[] = [];
    const first = publish(events, request("req_a", 0, [["rule_a", "owner_rule", hash("a")]]));
    const second = publish(
      events,
      request("req_b", 1, [["norm_1", "normalization_result", hash("n")]], { origin: "lervo" }),
    );
    expect(second.version).toBe(2);
    expect(second.manifestDigest).not.toBe(first.manifestDigest);
    expect(second.ruleSetDigest).toBe(first.ruleSetDigest);
  });

  it("gives the same rule text the same rule-set digest under any version number", () => {
    const items = [{ itemId: "rule_a", kind: "owner_rule" as const, contentHash: hash("a") }];
    expect(knowledgeRuleSetDigest(items)).toBe(knowledgeRuleSetDigest([...items]));
  });
});

describe("knowledge write decisions", () => {
  it("publishes an owner rule into an empty store", () => {
    const decision = decideKnowledgeWrite(
      foldKnowledgeStore([]),
      request("req_a", 0, [["rule_a", "owner_rule", hash("a")]]),
      "local",
    );
    expect(decision).toMatchObject({
      outcome: "publish",
      version: 1,
      itemChanges: [{ itemId: "rule_a", change: "added", contentHash: hash("a") }],
    });
  });

  it("returns the version an already applied request produced", () => {
    const events: KnowledgeStoreEvent[] = [];
    const first = request("req_a", 0, [["rule_a", "owner_rule", hash("a")]]);
    const ledger = publish(events, first);
    expect(decideKnowledgeWrite(ledger, first, "hub")).toEqual({
      outcome: "already_applied",
      version: 1,
    });
  });

  it("publishes the later of two conflicting owner statements and reports the text it replaces", () => {
    const events: KnowledgeStoreEvent[] = [];
    const ledger = publish(
      events,
      request("req_a", 0, [["rule_a", "owner_rule", hash("a")]]),
      request("req_b", 1, [["rule_a", "owner_rule", hash("b")]]),
    );
    const decision = decideKnowledgeWrite(
      ledger,
      request("req_c", 1, [["rule_a", "owner_rule", hash("c")]]),
      "hub",
    );
    // The owner decided on 2026-11-30 that the later statement is in effect, without waiting.
    expect(decision).toMatchObject({
      outcome: "publish",
      version: 3,
      itemChanges: [{ itemId: "rule_a", change: "changed", contentHash: hash("c") }],
      supersededOwnerItems: [{ itemId: "rule_a", discardedContentHash: hash("b") }],
    });
  });

  it("lets a later amend bring back a rule retired from the same base, and reports it", () => {
    const events: KnowledgeStoreEvent[] = [];
    const ledger = publish(
      events,
      request("req_a", 0, [["rule_a", "owner_rule", hash("a")]]),
      request("req_retire", 1, [["rule_a", "owner_rule", null]]),
    );
    expect(ledger.items.has("rule_a")).toBe(false);
    expect(
      decideKnowledgeWrite(
        ledger,
        request("req_amend", 1, [["rule_a", "owner_rule", hash("b")]]),
        "hub",
      ),
    ).toMatchObject({
      outcome: "publish",
      supersededOwnerItems: [{ itemId: "rule_a", discardedContentHash: null }],
    });
  });

  it("lets an owner's second correction follow its own unreplicated first", () => {
    const events: KnowledgeStoreEvent[] = [];
    publish(events, request("req_a", 0, [["rule_a", "owner_rule", hash("a")]]));
    // Both corrections were read at version 1; the replica had not yet seen the first.
    const ledger = publish(events, request("req_first", 1, [["rule_a", "owner_rule", hash("b")]]));
    const second = request("req_second", 1, [["rule_a", "owner_rule", hash("c")]], {
      afterRequestIds: ["req_first"],
    });
    expect(decideKnowledgeWrite(ledger, second, "hub")).toMatchObject({
      outcome: "publish",
      version: 3,
      itemChanges: [{ itemId: "rule_a", change: "changed", contentHash: hash("c") }],
    });
    // Without the chain the first correction is replaced, and the owner is told.
    expect(decideKnowledgeWrite(ledger, { ...second, afterRequestIds: [] }, "hub")).toMatchObject({
      outcome: "publish",
      supersededOwnerItems: [{ itemId: "rule_a", discardedContentHash: hash("b") }],
    });
  });

  it("compares a request without a predecessor that was not applied", () => {
    const events: KnowledgeStoreEvent[] = [];
    publish(events, request("req_a", 0, [["rule_a", "owner_rule", hash("a")]]));
    // Another host's correction lands first; this host's later-received correction replaces it.
    const ledger = publish(events, request("req_other", 1, [["rule_a", "owner_rule", hash("o")]]));
    expect(
      decideKnowledgeWrite(
        ledger,
        request("req_first", 1, [["rule_a", "owner_rule", hash("b")]]),
        "hub",
      ),
    ).toMatchObject({
      outcome: "publish",
      supersededOwnerItems: [{ itemId: "rule_a", discardedContentHash: hash("o") }],
    });
    // req_first was never applied, so it contributes nothing: the follow-up replaces the same text.
    expect(
      decideKnowledgeWrite(
        ledger,
        request("req_second", 1, [["rule_a", "owner_rule", hash("c")]], {
          afterRequestIds: ["req_first"],
        }),
        "hub",
      ),
    ).toMatchObject({
      outcome: "publish",
      supersededOwnerItems: [{ itemId: "rule_a", discardedContentHash: hash("o") }],
    });
    // A follow-up that touches another rule replaces nothing.
    expect(
      decideKnowledgeWrite(
        ledger,
        request("req_third", 2, [["rule_b", "owner_rule", hash("d")]], {
          afterRequestIds: ["req_first"],
        }),
        "hub",
      ),
    ).toMatchObject({ outcome: "publish", version: 3, supersededOwnerItems: [] });
  });

  it("rejects a derived write whose owner text changed and never records it as a conflict", () => {
    const events: KnowledgeStoreEvent[] = [];
    const ledger = publish(
      events,
      request("req_a", 0, [["rule_a", "owner_rule", hash("a")]]),
      request("req_b", 1, [["rule_a", "owner_rule", hash("b")]]),
    );
    expect(
      decideKnowledgeWrite(
        ledger,
        request("req_canon", 1, [["rule_a", "owner_rule", hash("d")]], { origin: "lervo" }),
        "hub",
      ),
    ).toEqual({ outcome: "rejected", failureCode: "base_superseded", itemIds: ["rule_a"] });
  });

  it("applies a rebuildable item in receipt order even when its base is stale", () => {
    const events: KnowledgeStoreEvent[] = [];
    const ledger = publish(
      events,
      request("req_a", 0, [["norm_1", "normalization_result", hash("a")]], { origin: "lervo" }),
      request("req_b", 1, [["norm_1", "normalization_result", hash("b")]], { origin: "lervo" }),
    );
    expect(
      decideKnowledgeWrite(
        ledger,
        request("req_c", 1, [["norm_1", "normalization_result", hash("c")]], { origin: "lervo" }),
        "hub",
      ),
    ).toMatchObject({ outcome: "publish", version: 3 });
  });

  it("rejects an agent memory write whose base moved, and publishes one on the current text", () => {
    const events: KnowledgeStoreEvent[] = [];
    const ledger = publish(
      events,
      request("req_a", 0, [["memory_1", "agent_memory", hash("a")]], { origin: "lervo" }),
      request("req_b", 1, [["memory_1", "agent_memory", hash("b")]], { origin: "lervo" }),
    );
    expect(
      decideKnowledgeWrite(
        ledger,
        request("req_c", 1, [["memory_1", "agent_memory", hash("c")]], { origin: "lervo" }),
        "local",
      ),
    ).toEqual({ outcome: "rejected", failureCode: "base_superseded", itemIds: ["memory_1"] });
    expect(
      decideKnowledgeWrite(
        ledger,
        request("req_d", 0, [["memory_2", "agent_memory", hash("d")]], { origin: "lervo" }),
        "local",
      ),
    ).toMatchObject({ outcome: "publish", version: 3 });
    expect(
      decideKnowledgeWrite(
        ledger,
        request("req_e", 2, [["memory_1", "agent_memory", hash("c")]], { origin: "lervo" }),
        "local",
      ),
    ).toMatchObject({ outcome: "publish", version: 3 });
  });

  it("reports an unchanged write without publishing", () => {
    const events: KnowledgeStoreEvent[] = [];
    const ledger = publish(events, request("req_a", 0, [["rule_a", "owner_rule", hash("a")]]));
    expect(
      decideKnowledgeWrite(
        ledger,
        request("req_b", 1, [["rule_a", "owner_rule", hash("a")]]),
        "hub",
      ),
    ).toEqual({ outcome: "unchanged", version: 1 });
  });

  it("rejects a base newer than the store, a repeated item, and a changed kind", () => {
    const events: KnowledgeStoreEvent[] = [];
    const ledger = publish(events, request("req_a", 0, [["rule_a", "owner_rule", hash("a")]]));
    expect(
      decideKnowledgeWrite(
        ledger,
        request("req_b", 5, [["rule_a", "owner_rule", hash("b")]]),
        "hub",
      ),
    ).toMatchObject({ outcome: "rejected", failureCode: "request_invalid" });
    expect(
      decideKnowledgeWrite(
        ledger,
        request("req_c", 1, [
          ["rule_b", "owner_rule", hash("b")],
          ["rule_b", "owner_rule", hash("c")],
        ]),
        "hub",
      ),
    ).toMatchObject({ outcome: "rejected", failureCode: "request_invalid" });
    expect(
      decideKnowledgeWrite(ledger, request("req_d", 1, [["rule_a", "claim", hash("b")]]), "hub"),
    ).toMatchObject({ outcome: "rejected", failureCode: "request_invalid" });
  });

  it("folds conflicts open and closed, and keeps each session's newest acknowledgement", () => {
    const events: KnowledgeStoreEvent[] = [
      {
        type: "knowledge.store.conflict.recorded",
        payload: {
          itemId: "rule_a",
          publishedVersion: 2,
          requestId: "req_c",
          baseVersion: 1,
          afterRequestIds: [],
          proposedContentHash: hash("c"),
          occurredAt: at,
        },
      },
      {
        type: "knowledge.delivery.acknowledged",
        payload: {
          sessionDigest: "sha256:" + "7".repeat(64),
          agentId: "agt_1",
          version: 2,
          ruleSetDigest: hash("r"),
          appliedRuleIds: ["rule_a"],
          occurredAt: at,
        },
      },
    ];
    expect(foldKnowledgeStore(events).conflicts.get("rule_a")).toHaveLength(1);
    expect(
      foldKnowledgeStore(events).acknowledgements.get("sha256:" + "7".repeat(64))?.ruleSetDigest,
    ).toBe(hash("r"));
    events.push({
      type: "knowledge.store.conflict.resolved",
      payload: {
        itemId: "rule_a",
        chosenContentHash: hash("c"),
        discardedContentHash: hash("b"),
        version: 3,
        occurredAt: at,
      },
    });
    expect(foldKnowledgeStore(events).conflicts.has("rule_a")).toBe(false);
  });
});
