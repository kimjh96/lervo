// What one delivery keeps of its session's state (ADR-0989): the adjustment, one write per change,
// and both failures when a delivery fails and its adjustment cannot be kept either.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { keepAdjustment, readKeptSession } from "../src/terminal-kept-session.js";
import {
  emptiedKnowledgeSession,
  type TerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";

const roots: string[] = [];
const now = new Date("2026-12-31T09:00:00.000Z");

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function owner() {
  const evidenceRoot = await mkdtemp(join(tmpdir(), "lervo-kept-session-"));
  roots.push(evidenceRoot);
  return { evidenceRoot, provider: "claude" as const, providerSessionId: "session-1", now };
}

const recorded = (current: TerminalKnowledgeSession): TerminalKnowledgeSession => ({
  ...current,
  everyReplyRecorded: "context",
});

describe("the session state one delivery keeps", () => {
  it("writes the adjustment only once it is kept, for the context it belongs to", async () => {
    const input = await owner();
    const kept = await readKeptSession({ ...input, session: recorded });
    expect((await readKeptSession(input)).adjusted).not.toHaveProperty("everyReplyRecorded");
    await kept.keepAdjusted();
    expect((await readKeptSession(input)).adjusted).toEqual(kept.adjusted);
    const subagent = await readKeptSession({ ...input, subagentId: "sub-1" });
    expect(subagent.adjusted).not.toHaveProperty("everyReplyRecorded");
  });

  it("holds what the context held already from then on, beside what another delivery wrote", async () => {
    const input = await owner();
    const kept = await readKeptSession(input);
    const other = await readKeptSession(input);
    const before = kept.adjusted;
    await other.add({ ...before, delivered: { rule_other: "a" } });
    await kept.carry(before, { ...before, delivered: { rule_start: "b" } });
    expect(kept.adjusted.delivered).toEqual({ rule_start: "b" });
    const both = { rule_other: "a", rule_start: "b" };
    expect((await readKeptSession(input)).adjusted.delivered).toEqual(both);
    await kept.add(recorded(kept.adjusted));
    expect((await readKeptSession(input)).adjusted).toMatchObject({
      delivered: both,
      everyReplyRecorded: "context",
    });
  });

  it("adds its marks and files beside those of a hook that ran at once", async () => {
    const input = await owner();
    const first = await readKeptSession(input);
    const second = await readKeptSession(input);
    await first.add({
      ...first.adjusted,
      delivered: { memory_first: "a" },
      deniedScopes: ["path:a"],
      writtenPaths: ["a.ts"],
      governingToldPaths: ["a.ts"],
      rulesLeftOut: ["rule_a"],
    });
    await second.add({
      ...second.adjusted,
      delivered: { memory_second: "b" },
      deniedScopes: ["path:b"],
      writtenPaths: ["b.ts"],
      rulesLeftOut: ["rule_b"],
    });
    const { adjusted } = await readKeptSession(input);
    expect(adjusted.delivered).toEqual({ memory_first: "a", memory_second: "b" });
    expect([...adjusted.deniedScopes].sort()).toEqual(["path:a", "path:b"]);
    expect([...adjusted.writtenPaths!].sort()).toEqual(["a.ts", "b.ts"]);
    expect(adjusted.governingToldPaths).toEqual(["a.ts"]);
    expect([...adjusted.rulesLeftOut!].sort()).toEqual(["rule_a", "rule_b"]);
  });

  it("puts back nothing that a compaction emptied while its hook ran", async () => {
    const input = await owner();
    const earlier = await readKeptSession(input);
    await earlier.add({
      ...earlier.adjusted,
      delivered: { rule_lost: "a" },
      governingToldPaths: ["lost.ts"],
    });
    const running = await readKeptSession(input);
    const start = await readKeptSession({
      ...input,
      session: (current) => emptiedKnowledgeSession(current, new Date()),
    });
    await start.keepAdjusted();
    await running.add({
      ...running.adjusted,
      delivered: { ...running.adjusted.delivered, rule_new: "b" },
      governingToldPaths: ["lost.ts", "new.ts"],
    });
    const { adjusted } = await readKeptSession(input);
    expect(adjusted.delivered).toEqual({ rule_new: "b" });
    expect(adjusted.governingToldPaths).toEqual(["new.ts"]);
    expect(adjusted.contextStartedAt).toBe(start.adjusted.contextStartedAt);
  });

  it("writes an adjustment that is not on disk yet before it adds its marks", async () => {
    const input = await owner();
    const earlier = await readKeptSession(input);
    await earlier.add({ ...earlier.adjusted, delivered: { rule_lost: "a" } });
    const start = await readKeptSession({
      ...input,
      session: (current) => emptiedKnowledgeSession(current, new Date()),
    });
    await start.add({ ...start.adjusted, delivered: { rule_new: "b" } });
    const { adjusted } = await readKeptSession(input);
    expect(adjusted.delivered).toEqual({ rule_new: "b" });
    expect(adjusted.contextStartedAt).toBe(start.adjusted.contextStartedAt);
  });

  it("takes back only its own marks when its answer never goes out", async () => {
    const input = await owner();
    const failed = await readKeptSession(input);
    await failed.add({ ...failed.adjusted, delivered: { rule_unsent: "a" } });
    const other = await readKeptSession(input);
    await other.add({
      ...other.adjusted,
      delivered: { ...other.adjusted.delivered, rule_other: "b" },
    });
    await failed.keepAdjusted();
    expect((await readKeptSession(input)).adjusted.delivered).toEqual({ rule_other: "b" });
  });

  it("throws the delivery's failure together with that of the write beside it", async () => {
    const delivery = new Error("record failed");
    const write = new Error("disk full");
    const keepAdjusted = vi.fn().mockRejectedValue(write);
    await expect(keepAdjustment({ keepAdjusted }, delivery)).rejects.toMatchObject({
      errors: [delivery, write],
      cause: write,
    });
    expect(keepAdjusted).toHaveBeenCalledOnce();
  });
});
