// ADR-0795: a turn's end that could not get Git's answer on its checkout's pushed heads leaves the
// check unfinished. Each checkout's private file keeps it until an end there gets the answer, and
// the attention report shows it all that time (owner rule `rule_71ba2fb394f82b0827829cd2`).
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { attributeOperatingAttention } from "../src/operating-attention-ownership.js";
import {
  claimPushedHeadsNoted,
  notePushedHeadsAnswer,
  PUSHED_HEADS_UNANSWERED,
  pushedHeadsUnansweredAttentionItems,
  readPushedHeadsUnanswered,
} from "../src/pushed-heads-unanswered.js";
import type { ClaimedPushes } from "../src/work-pushed-marker.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A repository root with checkouts that exist, as an end notes only its own checkout. */
async function repository(...names: string[]) {
  const root = await mkdtemp(join(tmpdir(), "lervo-pushed-unanswered-"));
  roots.push(root);
  const checkouts = await Promise.all(
    names.map(async (name) => {
      const checkout = join(root, "work", name);
      await mkdir(checkout, { recursive: true });
      return checkout;
    }),
  );
  return { root, checkouts };
}

const noted = async (root: string) =>
  (await readdir(join(root, PUSHED_HEADS_UNANSWERED)).catch(() => [] as string[])).filter(
    (name) => !name.startsWith("."),
  );

const first = new Date("2026-12-08T12:00:00.000Z");
const second = new Date("2026-12-08T12:30:00.000Z");
const third = new Date("2026-12-08T13:00:00.000Z");

describe("pushed heads Git could not check (ADR-0795)", () => {
  it("shows a checkout stuck without an answer from its first end until one answers", async () => {
    const { root, checkouts } = await repository("juno");
    const [juno] = checkouts as [string];
    await notePushedHeadsAnswer(root, juno, 2, first);
    await notePushedHeadsAnswer(root, juno, 1, second);
    const [item] = pushedHeadsUnansweredAttentionItems(await readPushedHeadsUnanswered(root));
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
    await notePushedHeadsAnswer(root, juno, 0, third);
    expect(pushedHeadsUnansweredAttentionItems(await readPushedHeadsUnanswered(root))).toEqual([]);
    expect(await noted(root)).toEqual([]);
  });

  it("counts each checkout apart, and an answer in one leaves the other", async () => {
    const { root, checkouts } = await repository("juno", "noel");
    const [juno, noel] = checkouts as [string, string];
    await notePushedHeadsAnswer(root, juno, 2, first);
    await notePushedHeadsAnswer(root, noel, 3, second);
    expect(pushedHeadsUnansweredAttentionItems(await readPushedHeadsUnanswered(root))).toEqual([
      expect.objectContaining({ checkouts: 2, heads: 5, firstAt: first.toISOString() }),
    ]);
    await notePushedHeadsAnswer(root, juno, 0, third);
    expect(pushedHeadsUnansweredAttentionItems(await readPushedHeadsUnanswered(root))).toEqual([
      expect.objectContaining({ checkouts: 1, heads: 3, firstAt: second.toISOString() }),
    ]);
  });

  it("shows no path, and writes nothing for an answered checkout it never noted", async () => {
    const { root, checkouts } = await repository("juno");
    const [juno] = checkouts as [string];
    await notePushedHeadsAnswer(root, juno, 0, first);
    expect(await noted(root)).toEqual([]);
    await notePushedHeadsAnswer(root, juno, 1, first);
    const shown = JSON.stringify([
      await readPushedHeadsUnanswered(root),
      pushedHeadsUnansweredAttentionItems(await readPushedHeadsUnanswered(root)),
    ]);
    expect(shown).not.toContain(root);
    expect(shown).not.toContain("juno");
  });

  it("loses no checkout when ends in two checkouts note at once", async () => {
    for (let run = 0; run < 50; run += 1) {
      const { root, checkouts } = await repository("a", "b");
      const [a, b] = checkouts as [string, string];
      await Promise.all([
        notePushedHeadsAnswer(root, a, 2, first),
        notePushedHeadsAnswer(root, b, 1, first),
      ]);
      expect(await readPushedHeadsUnanswered(root)).toHaveLength(2);
    }
  });

  it("keeps a checkout still unanswered while an end elsewhere gets its answer", async () => {
    for (let run = 0; run < 50; run += 1) {
      const { root, checkouts } = await repository("a", "b");
      const [a, b] = checkouts as [string, string];
      await notePushedHeadsAnswer(root, b, 1, first);
      await Promise.all([
        notePushedHeadsAnswer(root, a, 3, second),
        notePushedHeadsAnswer(root, b, 0, second),
      ]);
      expect(pushedHeadsUnansweredAttentionItems(await readPushedHeadsUnanswered(root))).toEqual([
        expect.objectContaining({ checkouts: 1, heads: 3 }),
      ]);
    }
  });

  it("stops showing a removed checkout, and the next end elsewhere removes its file", async () => {
    const { root, checkouts } = await repository("gone", "kept");
    const [gone, kept] = checkouts as [string, string];
    await notePushedHeadsAnswer(root, gone, 1, first);
    await rm(gone, { recursive: true });
    expect(await readPushedHeadsUnanswered(root)).toEqual([]);
    expect(await noted(root)).toHaveLength(1);
    await notePushedHeadsAnswer(root, kept, 2, second);
    expect(await noted(root)).toHaveLength(1);
    expect(pushedHeadsUnansweredAttentionItems(await readPushedHeadsUnanswered(root))).toEqual([
      expect.objectContaining({ checkouts: 1, heads: 2 }),
    ]);
  });

  it("keeps the latest 32 checkouts, removing the oldest file past them", async () => {
    const names = Array.from({ length: 33 }, (_, index) => `c${index}`);
    const { root, checkouts } = await repository(...names);
    const directory = join(root, PUSHED_HEADS_UNANSWERED);
    // The checkout with n heads was noted n minutes after the first, so the one head is oldest.
    for (const [index, checkout] of checkouts.slice(0, 32).entries())
      await notePushedHeadsAnswer(root, checkout, index + 1, first);
    for (const name of await noted(root)) {
      const { heads } = JSON.parse(await readFile(join(directory, name), "utf8")) as {
        heads: number;
      };
      const at = new Date(first.getTime() + heads * 60_000);
      await utimes(join(directory, name), at, at);
    }
    await notePushedHeadsAnswer(root, checkouts[32]!, 70, second);
    expect(await noted(root)).toHaveLength(32);
    const left = await readPushedHeadsUnanswered(root);
    expect(left).toHaveLength(32);
    // The checkout noted with one head was the oldest, and it is the one gone.
    expect(left.some((item) => item.heads === 1)).toBe(false);
    expect(left.some((item) => item.heads === 70)).toBe(true);
  });

  it("reads only the latest 32 when an end left more", async () => {
    const names = Array.from({ length: 33 }, (_, index) => `c${index}`);
    const { root, checkouts } = await repository(...names);
    const directory = join(root, PUSHED_HEADS_UNANSWERED);
    await mkdir(directory, { recursive: true });
    // An end that wrote these could not remove the oldest; the one with one head is oldest.
    for (const [index, checkout] of checkouts.entries()) {
      const path = join(directory, `${String(index).padStart(64, "0")}.json`);
      const at = first.toISOString();
      await writeFile(
        path,
        JSON.stringify({ schemaVersion: 1, checkout, firstAt: at, since: at, heads: index + 1 }),
      );
      const written = new Date(first.getTime() + index * 60_000);
      await utimes(path, written, written);
    }
    const left = await readPushedHeadsUnanswered(root);
    expect(left).toHaveLength(32);
    expect(left.some((item) => item.heads === 1)).toBe(false);
  });
});

describe("claiming pushed heads with Git's answer noted (ADR-0795)", () => {
  const head = { commit: "a".repeat(40), ref: "refs/heads/work" };
  const claimed = (unanswered: number): ClaimedPushes => ({
    heads: [],
    unanswered: Array.from({ length: unanswered }, () => head),
    release: async () => undefined,
  });

  it("notes what the claim could not check, and removes the note once it can", async () => {
    const { root, checkouts } = await repository("juno");
    const checkout = { repositoryRoot: root, worktree: checkouts[0]! };
    const stuck = claimed(2);
    expect(
      await claimPushedHeadsNoted(
        checkout,
        async () => stuck,
        () => first,
      ),
    ).toBe(stuck);
    expect(await readPushedHeadsUnanswered(root)).toEqual([
      expect.objectContaining({ heads: 2, firstAt: first.toISOString() }),
    ]);
    await claimPushedHeadsNoted(
      checkout,
      async () => claimed(0),
      () => second,
    );
    expect(await readPushedHeadsUnanswered(root)).toEqual([]);
  });

  it("notes nothing outside Git, and returns the claim when the note cannot be written", async () => {
    const { root, checkouts } = await repository("juno");
    const checkout = { repositoryRoot: root, worktree: checkouts[0]! };
    expect(
      await claimPushedHeadsNoted(
        checkout,
        async () => null,
        () => first,
      ),
    ).toBe(null);
    expect(await noted(root)).toEqual([]);
    // The Lervo state cannot hold the note: a file stands where its directory goes.
    await mkdir(join(root, ".lervo/state"), { recursive: true });
    await writeFile(join(root, ".lervo/state/knowledge"), "");
    const stuck = claimed(1);
    expect(
      await claimPushedHeadsNoted(
        checkout,
        async () => stuck,
        () => first,
      ),
    ).toBe(stuck);
  });
});
