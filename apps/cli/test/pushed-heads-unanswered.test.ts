// ADR-0795: a turn's end that could not get Git's answer on its checkout's pushed heads leaves the
// check unfinished. The repository's private record keeps the checkout until an end there gets the
// answer, and the attention report shows it all that time (owner rule `rule_71ba2fb394f82b0827829cd2`).
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { attributeOperatingAttention } from "../src/operating-attention-ownership.js";
import {
  notePushedHeadsAnswer,
  PUSHED_HEADS_UNANSWERED,
  pushedHeadsUnansweredAttentionItems,
  readPushedHeadsUnanswered,
} from "../src/pushed-heads-unanswered.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository() {
  const root = await mkdtemp(join(tmpdir(), "lervo-pushed-unanswered-"));
  roots.push(root);
  return root;
}

const first = new Date("2026-12-08T12:00:00.000Z");
const second = new Date("2026-12-08T12:30:00.000Z");
const third = new Date("2026-12-08T13:00:00.000Z");

describe("pushed heads Git could not check (ADR-0795)", () => {
  it("shows a checkout stuck without an answer from its first end until one answers", async () => {
    const root = await repository();
    await notePushedHeadsAnswer(root, "/work/juno", 2, first);
    await notePushedHeadsAnswer(root, "/work/juno", 1, second);
    const stuck = await readPushedHeadsUnanswered(root);
    const [item] = pushedHeadsUnansweredAttentionItems(stuck);
    expect(item).toMatchObject({
      kind: "pushed_heads_unanswered",
      state: "observed",
      checkouts: 1,
      heads: 1,
      firstAt: first.toISOString(),
      since: second.toISOString(),
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
    });
    expect(item!.instruction).toContain("Git could not say whether 1 pushed head in 1 checkout");
    // Nothing waits on the owner: each end there asks Git again.
    expect(attributeOperatingAttention(item!, third).attribution).toMatchObject({
      actor: "turn end",
      waitingSince: first.toISOString(),
    });
    await notePushedHeadsAnswer(root, "/work/juno", 0, third);
    expect(pushedHeadsUnansweredAttentionItems(await readPushedHeadsUnanswered(root))).toEqual([]);
  });

  it("counts each checkout apart, and an answer in one leaves the other", async () => {
    const root = await repository();
    await notePushedHeadsAnswer(root, "/work/juno", 2, first);
    await notePushedHeadsAnswer(root, "/work/noel", 3, second);
    expect(pushedHeadsUnansweredAttentionItems(await readPushedHeadsUnanswered(root))).toEqual([
      expect.objectContaining({ checkouts: 2, heads: 5, firstAt: first.toISOString() }),
    ]);
    await notePushedHeadsAnswer(root, "/work/juno", 0, third);
    expect(pushedHeadsUnansweredAttentionItems(await readPushedHeadsUnanswered(root))).toEqual([
      expect.objectContaining({ checkouts: 1, heads: 3, firstAt: second.toISOString() }),
    ]);
  });

  it("keeps no path, and writes nothing for an answered checkout it never noted", async () => {
    const root = await repository();
    await notePushedHeadsAnswer(root, "/work/juno", 0, first);
    expect(await readFile(join(root, PUSHED_HEADS_UNANSWERED), "utf8").catch(() => null)).toBe(
      null,
    );
    await notePushedHeadsAnswer(root, "/work/juno", 1, first);
    expect(await readFile(join(root, PUSHED_HEADS_UNANSWERED), "utf8")).not.toContain("/work");
  });
});
