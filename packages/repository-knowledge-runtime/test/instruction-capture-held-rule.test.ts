import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  holdOwnerRule,
  pruneHeldOwnerRules,
  readHeldCaptures,
} from "../src/instruction-capture-held-rule.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-held-rules-"));
  roots.push(root);
  return root;
}

const day = (count: number) =>
  new Date(Date.parse("2026-12-01T00:00:00.000Z") + count * 86_400_000);
const proposed = { title: "Hide maintenance agents", statement: "The sidebar hides them." };
const hold = (root: string, at: Date) =>
  holdOwnerRule(root, { proposed, reasonIds: ["cross_check_disagreed"], now: at });

describe("how long a held rule stays", () => {
  it("stays 30 days, and for the last seven the list says when it goes", async () => {
    const root = await repository();
    await hold(root, day(0));
    await pruneHeldOwnerRules(root, day(22));
    expect((await readHeldCaptures(root))[0]).not.toHaveProperty("removeAfter");
    await pruneHeldOwnerRules(root, day(23));
    expect((await readHeldCaptures(root))[0]).toMatchObject({
      removeAfter: day(30).toISOString(),
    });
    await pruneHeldOwnerRules(root, day(29));
    expect(await readHeldCaptures(root)).toHaveLength(1);
    await pruneHeldOwnerRules(root, day(30));
    expect(await readHeldCaptures(root)).toEqual([]);
  });

  it("is listed as leaving for seven days even when nothing ran for a month", async () => {
    const root = await repository();
    await hold(root, day(0));
    await pruneHeldOwnerRules(root, day(90));
    expect((await readHeldCaptures(root))[0]).toMatchObject({
      removeAfter: day(97).toISOString(),
    });
    await pruneHeldOwnerRules(root, day(96));
    expect(await readHeldCaptures(root)).toHaveLength(1);
    await pruneHeldOwnerRules(root, day(97));
    expect(await readHeldCaptures(root)).toEqual([]);
  });

  it("starts over when the same rule is submitted again", async () => {
    const root = await repository();
    await hold(root, day(0));
    await pruneHeldOwnerRules(root, day(25));
    await hold(root, day(26));
    expect((await readHeldCaptures(root))[0]).not.toHaveProperty("removeAfter");
    await pruneHeldOwnerRules(root, day(40));
    expect(await readHeldCaptures(root)).toHaveLength(1);
  });
});
