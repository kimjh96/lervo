// What one delivery keeps of its session's state (ADR-0989): the adjustment, one write per change,
// and both failures when a delivery fails and its adjustment cannot be kept either.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { keepAdjustment, readKeptSession } from "../src/terminal-kept-session.js";
import type { TerminalKnowledgeSession } from "../src/terminal-knowledge-session.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function owner() {
  const evidenceRoot = await mkdtemp(join(tmpdir(), "lervo-kept-session-"));
  roots.push(evidenceRoot);
  return { evidenceRoot, provider: "claude" as const, providerSessionId: "session-1" };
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
    await kept.keep(kept.adjusted);
    expect((await readKeptSession(input)).adjusted).toEqual(kept.adjusted);
    const subagent = await readKeptSession({ ...input, subagentId: "sub-1" });
    expect(subagent.adjusted).not.toHaveProperty("everyReplyRecorded");
  });

  it("holds what the context held already from then on, beside what another delivery wrote", async () => {
    const input = await owner();
    const kept = await readKeptSession(input);
    const other = await readKeptSession(input);
    const before = kept.adjusted;
    await other.keep({ ...before, delivered: { rule_other: "a" } });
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

  it("throws the delivery's failure together with that of the write beside it", async () => {
    const { adjusted } = await readKeptSession(await owner());
    const delivery = new Error("record failed");
    const write = new Error("disk full");
    const keep = vi.fn().mockRejectedValue(write);
    await expect(keepAdjustment({ adjusted, keep }, delivery)).rejects.toMatchObject({
      errors: [delivery, write],
      cause: write,
    });
    expect(keep).toHaveBeenCalledWith(adjusted);
  });
});
