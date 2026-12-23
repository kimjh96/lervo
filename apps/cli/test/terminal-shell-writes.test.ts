import type { KnowledgeDeliveryTrigger, KnowledgeRuleProfile } from "@lervo/repository-knowledge";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  emptiedKnowledgeSession,
  type TerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";
import { readShellWrites } from "../src/terminal-shell-writes.js";

const look = vi.hoisted(() => ({
  changed: [] as readonly string[] | null,
  looks: 0,
  committedUnknown: false,
}));
vi.mock("../src/checkout-changed-files.js", () => ({
  lookAtCheckout: async (_root: string, since: Date | null) => {
    look.looks += 1;
    const { changed, committedUnknown } = look;
    if (since === null) return { changed, written: [] };
    if (changed === null || committedUnknown) return { changed, written: null };
    return {
      changed,
      written: changed
        .filter((path) => !path.startsWith("older/"))
        .map((path) => ({ path, at: since.getTime() })),
    };
  },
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
  look.committedUnknown = false;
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

  it("looks at the next call after a command that may write and commits, whatever rules are awaited", async () => {
    const both = await at([possible, commit], EMPTY_TERMINAL_KNOWLEDGE_SESSION, start);
    const left = both.after({ ...EMPTY_TERMINAL_KNOWLEDGE_SESSION, delivered: held }, given);
    expect(left.unprovenWrites).toEqual({ since: start.toISOString(), committed: true });
    look.changed = ["apps/b.ts"];
    const next = await at([read], left, after(1));
    expect(next.written).toEqual({ kind: "written", paths: ["apps/b.ts"] });
    expect(next.after(left, given).unprovenWrites).toBeUndefined();
  });

  it("keeps the writes unproven when what was committed cannot be read", async () => {
    look.committedUnknown = true;
    const writes = await at([commit], waiting, after(1));
    expect(writes.written).toBeNull();
    // The files the commit takes were read, so the commit itself is checked.
    expect(writes.uncheckedCommit).toBe(false);
    expect(writes.after(waiting, given).unprovenWrites).toEqual({
      since: start.toISOString(),
      lookedAt: after(1).toISOString(),
    });
  });

  it("brings the rules back at the first call after an emptying, for all the turn wrote (ADR-0908)", async () => {
    look.changed = ["apps/b.ts"];
    const emptied = { ...waiting, writtenPaths: ["apps/a.ts"], writtenRulesDue: true as const };
    const writes = await at([read], emptied, after(1));
    expect(writes.written).toEqual({ kind: "written", paths: ["apps/a.ts", "apps/b.ts"] });
    expect(writes.found.map(({ path }) => path)).toEqual(["apps/b.ts"]);
    // They stay due until they are all given.
    expect(writes.after(emptied, given).writtenRulesDue).toBeUndefined();
    expect(writes.after(emptied, { ...given, writtenRulesLeft: true }).writtenRulesDue).toBe(true);
    expect(writes.after(emptied, { ...given, denied: true }).writtenRulesDue).toBe(true);
    // With nothing unproven it brings them without a look, and without them it brings nothing.
    const { unprovenWrites: _none, ...proven } = emptied;
    expect((await at([read], proven, after(2))).written).toEqual({
      kind: "written",
      paths: ["apps/a.ts"],
    });
    // A turn that only edited has no write to look for, so only the rules left keep them due.
    const edited = await at([read], proven, after(2));
    expect(edited.after(proven, { ...given, writtenRulesLeft: true }).writtenRulesDue).toBe(true);
    expect(edited.after(proven, given).writtenRulesDue).toBeUndefined();
    const { writtenRulesDue: _due, ...settled } = proven;
    expect((await at([read], settled, after(3))).written).toBeNull();
    expect(look.looks).toBe(1);
  });

  it("keeps the rules due after an emptying and a failed look, and brings those for any file at once (ADR-0908)", async () => {
    const lookedAt = after(0).toISOString();
    // A look that failed before the emptying does not delay the first one after it.
    const emptied = emptiedKnowledgeSession(
      { ...waiting, unprovenWrites: { since: start.toISOString(), lookedAt } },
      after(1),
    );
    look.changed = null;
    const failed = await at([read], emptied, after(2));
    expect(look.looks).toBe(1);
    expect(failed.written).toEqual({ kind: "written", paths: [], unseen: true });
    // A file it knows of does not hide that the look failed.
    const known = await at([read], { ...emptied, writtenPaths: ["apps/a.ts"] }, after(2));
    expect(known.written).toEqual({ kind: "written", paths: ["apps/a.ts"], unseen: true });
    look.looks = 1;
    const left = failed.after({ ...emptied, delivered: held }, given);
    expect(left.writtenRulesDue).toBe(true);
    // The next look waits its interval, and comes though no rule for any file is awaited. Until
    // then each call can bring the rules that did not fit.
    look.changed = ["apps/b.ts"];
    const between = await at([read], left, after(10_001));
    expect(between.written).toEqual({ kind: "written", paths: [], unseen: true });
    expect(between.after(left, given).writtenRulesDue).toBe(true);
    expect(look.looks).toBe(1);
    const looked = await at([read], left, after(10_002));
    expect(looked.written).toEqual({ kind: "written", paths: ["apps/b.ts"] });
    expect(looked.after(left, given).writtenRulesDue).toBeUndefined();
  });

  it("makes rules due at an emptying only in a turn that wrote or may have (ADR-0908)", () => {
    const due = (fields: Partial<TerminalKnowledgeSession>) =>
      emptiedKnowledgeSession({ ...EMPTY_TERMINAL_KNOWLEDGE_SESSION, ...fields }, start)
        .writtenRulesDue;
    expect(due({ writtenPaths: ["apps/a.ts"] })).toBe(true);
    expect(due({ unprovenWrites: { since: start.toISOString() } })).toBe(true);
    expect(due({})).toBeUndefined();
  });

  it("keeps the rules held before an emptying only while a write is unproven (ADR-0908)", async () => {
    const heldBefore = [{ until: after(5).toISOString(), rules: held }];
    const session = { ...waiting, heldBefore };
    look.committedUnknown = true;
    const failed = await at([commit], session, after(10));
    expect(failed.after(session, given).heldBefore).toEqual(heldBefore);
    look.committedUnknown = false;
    const looked = await at([commit], session, after(20));
    expect(looked.after(session, given).heldBefore).toBeUndefined();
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
