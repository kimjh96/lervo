import type { KnowledgeDeliveryTrigger, KnowledgeRuleProfile } from "@lervo/repository-knowledge";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  type TerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";
import { readShellWrites } from "../src/terminal-shell-writes.js";

const look = vi.hoisted(() => ({ changed: [] as string[] | null, looks: 0 }));
vi.mock("../src/checkout-changed-files.js", () => ({
  changedCheckoutPaths: async () => {
    look.looks += 1;
    return look.changed;
  },
  pathsWrittenSince: async (_root: string, paths: readonly string[]) =>
    paths.filter((path) => !path.startsWith("older/")),
}));

const start = new Date("2026-12-22T08:00:00.000Z");
const after = (ms: number) => new Date(start.getTime() + ms);
const edit: KnowledgeRuleProfile = {
  ruleId: `rule_${"e".repeat(24)}`,
  title: "edit",
  text: "# edit\n",
  contentHash: `sha256:${"e".repeat(64)}`,
  weight: "normal",
  scope: { paths: [], roles: [], phases: [], actions: ["edit"] },
  state: "active",
  dormantBecause: null,
};
const held = { [edit.ruleId]: edit.contentHash };

const possible: KnowledgeDeliveryTrigger = { kind: "write", paths: ["pnpm"], possible: true };
const read: KnowledgeDeliveryTrigger = { kind: "read", paths: ["apps/a.ts"] };
const commit: KnowledgeDeliveryTrigger = { kind: "action", action: "commit" };
const waiting: TerminalKnowledgeSession = {
  ...EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  unprovenWrites: { since: start.toISOString() },
};
const given = { denied: false, writtenRulesLeft: false };

const at = (
  triggers: readonly KnowledgeDeliveryTrigger[],
  session: TerminalKnowledgeSession,
  now: Date,
) =>
  readShellWrites({
    executionRoot: "/repo",
    calls: triggers as never,
    triggers,
    session,
    rules: { rules: [edit] },
    now,
  });
const selectors = (writes: Awaited<ReturnType<typeof at>>) =>
  writes.steps.map((step) => step.rules);

beforeEach(() => {
  look.changed = [];
  look.looks = 0;
});

describe("what a session's shell commands wrote (ADR-0886)", () => {
  it("holds nothing for a command that may write, and remembers to look", async () => {
    const writes = await at([possible], EMPTY_TERMINAL_KNOWLEDGE_SESSION, start);
    expect(selectors(writes)).toEqual([{ kind: "read", paths: [] }]);
    expect(writes.steps[0]!.memory).toBe(possible);
    expect(look.looks).toBe(0);
    expect(writes.after(EMPTY_TERMINAL_KNOWLEDGE_SESSION, given).unprovenWrites).toEqual({
      since: start.toISOString(),
    });
    // A denied command did not run, so it wrote nothing.
    expect(
      writes.after(EMPTY_TERMINAL_KNOWLEDGE_SESSION, { ...given, denied: true }).unprovenWrites,
    ).toBeUndefined();
  });

  it("brings the rules for the files a later look finds, and then looks no more", async () => {
    look.changed = ["older/x.ts", "apps/b.ts"];
    const writes = await at([read], waiting, after(10_000));
    expect(writes.written).toEqual({ kind: "written", paths: ["apps/b.ts"] });
    expect(selectors(writes)).toEqual([read]);
    expect(writes.after(waiting, given).unprovenWrites).toBeUndefined();
    // Rules left for the next call keep the same files to look for.
    expect(writes.after(waiting, { ...given, writtenRulesLeft: true }).unprovenWrites).toEqual(
      waiting.unprovenWrites,
    );
  });

  it("does not look before the interval, or while no rule for editing is awaited", async () => {
    expect((await at([read], waiting, after(9_999))).written).toBeNull();
    await at([read], { ...waiting, delivered: held }, after(60_000));
    expect(look.looks).toBe(0);
  });

  it("looks at every commit and holds it for all it could take, right after the commit's own rules", async () => {
    look.changed = ["older/x.ts", "apps/b.ts"];
    const writes = await at([commit, commit], EMPTY_TERMINAL_KNOWLEDGE_SESSION, start);
    expect(selectors(writes)).toEqual([
      commit,
      { kind: "write", paths: ["older/x.ts", "apps/b.ts"] },
      commit,
    ]);
    expect(writes.uncheckedCommit).toBe(false);
    look.changed = [];
    expect(selectors(await at([commit], waiting, start))).toEqual([commit]);
  });

  it("keeps a possible write as one when the same command also commits", async () => {
    const writes = await at([possible, commit], EMPTY_TERMINAL_KNOWLEDGE_SESSION, start);
    expect(selectors(writes)).toEqual([possible, commit]);
  });

  it("never takes a failed look for one that found nothing", async () => {
    look.changed = null;
    const failed = await at([read], waiting, after(10_000));
    expect(failed.written).toBeNull();
    const left = failed.after(waiting, given);
    expect(left.unprovenWrites).toEqual({
      since: start.toISOString(),
      lookedAt: after(10_000).toISOString(),
    });
    // The next look waits its interval from the failed one.
    await at([read], left, after(19_999));
    expect(look.looks).toBe(1);
    await at([read], left, after(20_000));
    expect(look.looks).toBe(2);
    // A commit Lervo could not look at is held for every rule for editing, and said to be unchecked.
    const committing = await at([commit], waiting, after(1));
    expect(selectors(committing)).toEqual([commit, { kind: "write", paths: [], possible: true }]);
    expect(committing.uncheckedCommit).toBe(true);
  });
});
