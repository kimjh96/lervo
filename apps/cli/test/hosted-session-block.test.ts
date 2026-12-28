// ADR-0728: the session block's text and the notice of its size.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  REPOSITORY_RULE_SET_SCHEMA_VERSION,
  type RepositoryRuleSet,
} from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import { sessionBlock } from "../src/hosted-session-block.js";
import { roomGuideDigest } from "../src/room-guide.js";
import { sessionBlockAttentionItems } from "../src/session-block-attention.js";
import {
  readSessionBlockRecord,
  recordSessionBlockLaunch,
  SESSION_BLOCK_SIZE,
  sessionBlockMeasure,
} from "../src/session-block-size.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function set(rules: number, characters = 100): RepositoryRuleSet {
  return {
    schemaVersion: REPOSITORY_RULE_SET_SCHEMA_VERSION,
    authority: "store",
    emptyHost: false,
    version: 551,
    ruleSetDigest: "sha256:rules",
    deliverySetDigest: "sha256:delivery",
    unreadable: [],
    rules: Array.from({ length: rules }, (_, index) => ({
      ruleId: `rule_${String(index).padStart(24, "0")}`,
      contentHash: `sha256:${index}`,
      block: `Owner rule rule_${String(index).padStart(24, "0")}:\n${"x".repeat(characters)}`,
    })),
  };
}

const instructions = "The owner's instructions for you:\n- (habit) 밝고 짧은 해요체로 말해요.";

describe("the session block", () => {
  it("names only the two digests first, then every rule in full, then the instructions", () => {
    const block = sessionBlock({ set: set(2), miss: null }, instructions, 1)!;
    const lines = block.text.split("\n");
    expect(lines[0]).toMatch(
      /^Lervo session block: owner rules sha256:[0-9a-f]{64}; instructions sha256:[0-9a-f]{64}\.$/u,
    );
    expect(block.text).not.toContain("551");
    expect(block.text).toContain(`Owner rule rule_${"0".repeat(24)}:`);
    expect(block.text.endsWith(instructions)).toBe(true);
    expect(block.rules.map((rule) => rule.contentHash)).toEqual(["sha256:0", "sha256:1"]);
    // A new knowledge version with the same rules renders the same block.
    expect(
      sessionBlock({ set: { ...set(2), version: 552 }, miss: null }, instructions, 1)?.text,
    ).toBe(block.text);
  });

  it("says a set it cannot build is missing, and never carries part of one", () => {
    const block = sessionBlock({ set: null, miss: "unbuildable" }, instructions, 1)!;
    expect(block.text).toContain(
      "Lervo could not build the owner rules that apply to every action",
    );
    expect(block.text).toContain("`lervo knowledge rules`");
    expect(block.text.split("\n")[0]).toContain("owner rules unavailable");
    expect(block.rules).toEqual([]);
    // Unread rules are named, never guessed at.
    const unread = sessionBlock(
      { set: { ...set(1), unreadable: ["rule_x"] }, miss: null },
      null,
      0,
    )!;
    expect(unread.text).toContain("Owner rules Lervo could not read, so not shown here: rule_x");
  });

  it("ends with the room guide, whose size no rule of the owner's changes (ADR-0919)", () => {
    const guide = "How agents hand work over.";
    const plain = sessionBlock({ set: set(1), miss: null }, instructions, 1)!;
    const block = sessionBlock({ set: set(1), miss: null }, instructions, 1, guide)!;
    expect(plain.guideDigest).toBeNull();
    expect(block.text).toBe(`${plain.text}\n\n${guide}`);
    expect(block.guideDigest).toBe(roomGuideDigest(guide));
    const at = new Date("2026-12-24T00:00:00.000Z");
    expect(sessionBlockMeasure(block, at).characters).toBe(
      sessionBlockMeasure(plain, at).characters,
    );
  });

  it("is absent when there is nothing to carry", () => {
    expect(sessionBlock({ set: set(0), miss: null }, null, 0)).toBeNull();
  });
});

describe("the session block's size notice", () => {
  it("appears above 4,000 characters, names the longest rules, and clears at or under it", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-session-block-size-"));
    roots.push(root);
    const at = new Date("2026-12-06T00:00:00.000Z");
    const large = sessionBlock({ set: set(9, 500), miss: null }, instructions, 1)!;
    await recordSessionBlockLaunch(root, {
      kind: "carried",
      measure: sessionBlockMeasure(large, at),
    });
    const items = sessionBlockAttentionItems(await readSessionBlockRecord(root));
    expect(items).toEqual([
      expect.objectContaining({
        kind: "session_block_large",
        state: "observed",
        characters: large.text.length,
        threshold: 4000,
        rules: 9,
        instructions: 1,
        unplacedRules: 9,
        launchedAt: at.toISOString(),
        actionOwner: "agent",
        requiresUserAction: false,
        blocking: false,
      }),
    ]);
    expect((items[0] as { largestRules: unknown[] }).largestRules).toHaveLength(3);
    // Nothing was cut for its size.
    expect(large.rules).toHaveLength(9);
    const small = sessionBlock({ set: set(2), miss: null }, null, 0)!;
    await recordSessionBlockLaunch(root, {
      kind: "carried",
      measure: sessionBlockMeasure(small, at),
    });
    expect(sessionBlockAttentionItems(await readSessionBlockRecord(root))).toEqual([]);
  });

  it("keeps keys it does not own, and clears an unsupported CLI when a block is carried", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-session-block-size-"));
    roots.push(root);
    const at = new Date("2026-12-06T00:00:00.000Z");
    const everyReply = { at: at.toISOString(), characters: 157, threshold: 1000 };
    await writePrivateJsonFile(resolve(root, SESSION_BLOCK_SIZE), { schemaVersion: 1, everyReply });
    await recordSessionBlockLaunch(root, {
      kind: "unsupported",
      unsupported: { at: at.toISOString(), provider: "claude", version: "2.0.9" },
    });
    expect(sessionBlockAttentionItems(await readSessionBlockRecord(root))).toHaveLength(1);
    // A probe that could not tell replaces the earlier outcome, so no stale upgrade request stays.
    await recordSessionBlockLaunch(root, {
      kind: "unchecked",
      unchecked: { at: at.toISOString(), provider: "claude", version: null, reason: "help_failed" },
    });
    expect(
      sessionBlockAttentionItems(await readSessionBlockRecord(root)).map((item) => item.kind),
    ).toEqual(["session_block_unchecked"]);
    const block = sessionBlock({ set: set(1), miss: null }, null, 0)!;
    await recordSessionBlockLaunch(root, {
      kind: "carried",
      measure: sessionBlockMeasure(block, at),
    });
    expect(sessionBlockAttentionItems(await readSessionBlockRecord(root))).toEqual([]);
    const file = await readPrivateJsonFile(resolve(root, SESSION_BLOCK_SIZE), 64 * 1024);
    expect(file.status === "read" && (file.value as { everyReply?: unknown }).everyReply).toEqual(
      everyReply,
    );
  });
});
