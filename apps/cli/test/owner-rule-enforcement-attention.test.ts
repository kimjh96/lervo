import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { KnowledgeRuleEnforcement } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  ownerRuleUnenforcedItems,
  readOwnerRuleUnenforcedAttention,
  ownerRuleUnenforcedSummary,
  unreadableStoreCode,
} from "../src/owner-rule-enforcement-attention.js";

const profile = (extra: Partial<KnowledgeRuleEnforcement>): KnowledgeRuleEnforcement => ({
  basedOn: `sha256:${"a".repeat(64)}`,
  points: [],
  none: null,
  noMechanism: [],
  by: "owner",
  evidenceRefs: [],
  decidedAt: "2026-12-06T00:00:00.000Z",
  ...extra,
});

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("owner_rule_unenforced (ADR-0743)", () => {
  it("lists each rule in force no machine point checks, and one the store could not read", () => {
    const items = ownerRuleUnenforcedItems({
      rules: [
        {
          ruleId: "rule_b",
          title: "Watch checks",
          state: "active",
          enforcement: profile({ none: "permission" }),
        },
        {
          ruleId: "rule_c",
          title: "One host",
          state: "active",
          enforcement: profile({ points: [{ point: "review", check: "" }], noMechanism: ["ci"] }),
        },
        {
          ruleId: "rule_d",
          title: "No check yet",
          state: "dormant",
          enforcement: profile({ none: "no_mechanism" }),
        },
        {
          ruleId: "rule_e",
          title: "Language",
          state: "active",
          enforcement: profile({ points: [{ point: "turn_words", check: "" }] }),
        },
        { ruleId: "rule_f", title: "Retired", state: "retired" },
        { ruleId: "rule_h", title: "Superseded", state: "superseded" },
        { ruleId: "rule_g", title: "Undecided", state: "active" },
      ],
      unreadable: ["rule_a"],
    });
    expect(items).toMatchObject([
      {
        kind: "owner_rule_unenforced",
        itemId: "owner_rule_unenforced",
        actionOwner: "user",
        requiresUserAction: false,
        blocking: false,
        rules: [
          { ruleId: "rule_a", reason: "unreadable" },
          { ruleId: "rule_c", reason: "review_only" },
          { ruleId: "rule_d", reason: "no_mechanism" },
          { ruleId: "rule_g", reason: "no_profile" },
        ],
      },
    ]);
    expect(items[0]!.instruction).toContain("4 owner rules have no machine point");
    expect(ownerRuleUnenforcedSummary(items[0]!)).toBe(
      "rule_a unreadable · rule_c review_only (ci: no_mechanism) · rule_d no_mechanism · rule_g no_profile",
    );
  });

  it("raises nothing while every rule has a machine point, a permission, or a policy", () => {
    expect(
      ownerRuleUnenforcedItems({
        rules: [
          {
            ruleId: "rule_b",
            title: "Watch checks",
            state: "active",
            enforcement: profile({ none: "policy" }),
          },
          {
            ruleId: "rule_e",
            title: "Language",
            state: "active",
            enforcement: profile({ points: [{ point: "turn_words", check: "" }] }),
          },
        ],
        unreadable: [],
      }),
    ).toEqual([]);
  });

  it("shows rules it could not read instead of reading as every rule checked", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-unenforced-"));
    roots.push(root);
    const items = await readOwnerRuleUnenforcedAttention(root);
    expect(items).toMatchObject([
      { kind: "owner_rule_unenforced", rules: [], unreadableStore: expect.any(String) },
    ]);
    expect(items[0]!.instruction).toContain("is not known");
    expect(ownerRuleUnenforcedSummary(items[0]!)).toBe(
      `owner rules not read (${items[0]!.unreadableStore})`,
    );
  });

  it("names the store error's own code, and a generic one only for an error with none", () => {
    expect(unreadableStoreCode(Object.assign(new Error("locked"), { code: "SQLITE_BUSY" }))).toBe(
      "SQLITE_BUSY",
    );
    expect(unreadableStoreCode(new Error("no code"))).toBe("knowledge_store_unreadable");
    expect(unreadableStoreCode({ code: "" })).toBe("knowledge_store_unreadable");
    expect(unreadableStoreCode(null)).toBe("knowledge_store_unreadable");
  });
});
