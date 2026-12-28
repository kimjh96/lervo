import type { KnowledgeDeliveryTrigger, KnowledgeRuleProfile } from "@lervo/repository-knowledge";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  emptiedKnowledgeSession,
  filesLastWritten,
  type TerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";
import { parseKnowledgeSession } from "../src/terminal-stored-knowledge-session.js";
import type { CommitPlace } from "../src/terminal-commit-checkouts.js";
import { readShellWrites } from "../src/terminal-shell-writes.js";

const look = vi.hoisted(() => ({
  /** What other checkouts show as changed, by root. */
  others: {} as Record<string, readonly string[] | null>,
  /** What was written where earlier commands committed. */
  elsewhere: { files: [] as { path: string; at: number }[], unseen: [] as string[] },
  changed: [] as readonly string[] | null,
  looks: 0,
  committedUnknown: false,
}));
vi.mock("../src/checkout-changed-files.js", () => ({
  lookAtCheckout: async (root: string, since: Date | null) => {
    if (root !== "/repo") return { changed: look.others[root] ?? null, written: [] };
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

vi.mock("../src/terminal-commit-checkouts.js", () => ({
  commitPlace: async (_root: string, directory: string | undefined): Promise<CommitPlace> =>
    directory === undefined
      ? { kind: "own" }
      : directory === "/unmade"
        ? { kind: "unknown", directory }
        : directory in look.others
          ? { kind: "checkout", root: directory }
          : { kind: "ungoverned" },
  filesCommittedElsewhere: async () => look.elsewhere,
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
/** A commit that runs in another directory than the call's. */
const commitIn = (directory: string) => ({ ...commit, directory }) as KnowledgeDeliveryTrigger;
const waiting: TerminalKnowledgeSession = {
  ...EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  unprovenWrites: { since: start.toISOString() },
};
const given = { denied: false, writtenRulesLeft: false, remembers: true };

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
  look.others = {};
  look.elsewhere = { files: [], unseen: [] };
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
    expect(writes.writtenMemory).toEqual({ kind: "written", paths: ["apps/b.ts"] });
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

  it("brings the lessons on what a commit would take, and none when it cannot be read (ADR-1074)", async () => {
    const memory = async () =>
      (await at([commit], EMPTY_TERMINAL_KNOWLEDGE_SESSION, start)).steps.map((step) => [
        step.memory,
        step.ofCommit,
      ]);
    look.changed = ["older/x.ts", "apps/b.ts"];
    expect(await memory()).toEqual([
      [commit, undefined],
      [{ kind: "written", paths: ["older/x.ts", "apps/b.ts"] }, true],
    ]);
    look.changed = null;
    expect(await memory()).toEqual([
      [commit, undefined],
      [null, true],
    ]);
  });

  it("brings no lesson for files an earlier turn wrote (ADR-1074)", async () => {
    const session = emptiedKnowledgeSession(
      { ...EMPTY_TERMINAL_KNOWLEDGE_SESSION, lastWrittenPaths: ["apps/a.ts"] },
      start,
    );
    const writes = await at([read], session, after(1));
    expect(writes.written).toMatchObject({ paths: ["apps/a.ts"] });
    expect(writes.writtenMemory).toBeNull();
  });

  it("remembers through emptyings the last 128 lessons given, by the text given (ADR-1074)", () => {
    const hash = (digit: string) => `sha256:${digit.repeat(64)}`;
    const memory = (at: number) => `memory_${at.toString(16).padStart(24, "0")}`;
    const [older, other, line] = [memory(1), memory(2), memory(3)];
    const emptied = (session: TerminalKnowledgeSession) => emptiedKnowledgeSession(session, start);
    const first = emptied({
      ...EMPTY_TERMINAL_KNOWLEDGE_SESSION,
      delivered: { ...held, [older]: hash("1"), [other]: hash("1"), [line]: "subject:x" },
    });
    expect(first.delivered).toEqual({});
    expect(first.memoryGivenBefore).toEqual({ [older]: hash("1"), [other]: hash("1") });
    // An emptying after nothing was given keeps what was, and a newer text replaces the older.
    expect(emptied(first).memoryGivenBefore).toEqual(first.memoryGivenBefore);
    const second = emptied({ ...first, delivered: { [older]: hash("2") } });
    expect(Object.entries(second.memoryGivenBefore!)).toEqual([
      [other, hash("1")],
      [older, hash("2")],
    ]);
    expect(parseKnowledgeSession(JSON.stringify(second)).memoryGivenBefore).toEqual(
      second.memoryGivenBefore,
    );
    const many = Object.fromEntries(
      Array.from({ length: 128 }, (_, at) => [memory(100 + at), hash("3")]),
    );
    const full = emptied({ ...second, delivered: many });
    expect(full.memoryGivenBefore).toEqual(many);
    expect(emptied(EMPTY_TERMINAL_KNOWLEDGE_SESSION)).not.toHaveProperty("memoryGivenBefore");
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

  it("looks again after a call held with files found, for the lessons it left out (ADR-1074)", async () => {
    look.changed = ["apps/b.ts"];
    const heldCall = await at([read], waiting, after(10_000));
    const denied = { ...given, denied: true };
    // Its rules are all given now, so no rule for editing is awaited.
    const rulesGiven = { ...waiting, delivered: held };
    const left = heldCall.after(rulesGiven, denied);
    expect(left.unprovenWrites).toEqual({ ...waiting.unprovenWrites, lessonsDue: true });
    // A session without an agent has no lessons to wait for.
    expect(heldCall.after(rulesGiven, { ...denied, remembers: false }).unprovenWrites).toEqual(
      waiting.unprovenWrites,
    );
    expect(parseKnowledgeSession(JSON.stringify(left)).unprovenWrites).toEqual(left.unprovenWrites);
    expect(emptiedKnowledgeSession(left, start).unprovenWrites).toEqual(left.unprovenWrites);
    const next = await at([read], left, after(10_001));
    expect(next.writtenMemory).toEqual({ kind: "written", paths: ["apps/b.ts"] });
    // Held again, they stay due; allowed, they are given.
    expect(next.after(left, denied).unprovenWrites).toEqual(left.unprovenWrites);
    expect(next.after(left, given).unprovenWrites).toBeUndefined();
    // A failed look keeps them, and the next one waits its interval.
    look.changed = null;
    const failed = (await at([read], left, after(10_002))).after(left, given);
    expect(failed.unprovenWrites).toEqual({
      ...left.unprovenWrites,
      lookedAt: after(10_002).toISOString(),
    });
    look.looks = 0;
    await at([read], failed, after(20_001));
    expect(look.looks).toBe(0);
    await at([read], failed, after(20_002));
    expect(look.looks).toBe(1);
  });

  it("leaves no lessons due after a held call whose look found no file (ADR-1074)", async () => {
    const writes = await at([read], waiting, after(10_000));
    expect(look.looks).toBe(1);
    expect(writes.after(waiting, { ...given, denied: true }).unprovenWrites).toEqual(
      waiting.unprovenWrites,
    );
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

  it("brings an earlier turn's files without a look, and says so only when they are alone (ADR-1054)", async () => {
    const { writtenPaths: _paths, unprovenWrites: _none, ...neither } = waiting;
    const emptied = emptiedKnowledgeSession(
      { ...neither, lastWrittenPaths: ["apps/old.ts"] },
      after(1),
    );
    const alone = await at([read], emptied, after(2));
    expect(look.looks).toBe(0);
    expect(alone.written).toEqual({
      kind: "written",
      paths: ["apps/old.ts"],
      earlierTurn: true,
    });
    // While its rules are due, what this turn wrote joins its files and never takes their place.
    const wrote = await at([read], { ...emptied, writtenPaths: ["apps/a.ts"] }, after(2));
    expect(wrote.written).toEqual({ kind: "written", paths: ["apps/old.ts", "apps/a.ts"] });
    const running = { ...emptied, unprovenWrites: { since: start.toISOString() } };
    look.changed = ["apps/b.ts"];
    expect((await at([read], running, after(3))).written).toEqual({
      kind: "written",
      paths: ["apps/old.ts", "apps/b.ts"],
    });
    look.changed = null;
    expect((await at([read], running, after(3))).written).toEqual({
      kind: "written",
      paths: ["apps/old.ts"],
      unseen: true,
    });
    // Not due, they select nothing.
    const { writtenRulesDue: _due, ...settled } = emptied;
    expect((await at([read], settled, after(4))).written).toBeNull();
  });

  it("makes rules due at an emptying only in a session that wrote or may have (ADR-0908)", () => {
    const due = (fields: Partial<TerminalKnowledgeSession>) =>
      emptiedKnowledgeSession({ ...EMPTY_TERMINAL_KNOWLEDGE_SESSION, ...fields }, start)
        .writtenRulesDue;
    expect(due({ writtenPaths: ["apps/a.ts"] })).toBe(true);
    expect(due({ lastWrittenPaths: ["apps/a.ts"] })).toBe(true);
    expect(due({ unprovenWrites: { since: start.toISOString() } })).toBe(true);
    expect(due({})).toBeUndefined();
  });

  it("keeps an earlier turn's files at an emptying only while their rules are due (ADR-1054)", () => {
    const both = {
      ...EMPTY_TERMINAL_KNOWLEDGE_SESSION,
      lastWrittenPaths: ["apps/old.ts"],
      writtenPaths: ["apps/a.ts"],
    };
    const left = emptiedKnowledgeSession({ ...both, writtenRulesDue: true }, start);
    expect(filesLastWritten(left)).toEqual(["apps/old.ts", "apps/a.ts"]);
    // Once given, this turn's own files take their place, however often the context empties.
    expect(filesLastWritten(both)).toEqual(["apps/a.ts"]);
    const given = emptiedKnowledgeSession(both, start);
    expect(filesLastWritten(given)).toEqual(["apps/a.ts"]);
    expect(filesLastWritten(emptiedKnowledgeSession(given, after(1)))).toEqual(["apps/a.ts"]);
  });

  it("keeps the newest 64 files when two turns' files join (ADR-1054)", () => {
    const files = (turn: string) => Array.from({ length: 40 }, (_, at) => `apps/${turn}-${at}.ts`);
    const joined = filesLastWritten({
      ...EMPTY_TERMINAL_KNOWLEDGE_SESSION,
      lastWrittenPaths: [...files("old"), "apps/new-0.ts"],
      writtenPaths: files("new"),
      writtenRulesDue: true,
    });
    expect(joined).toEqual([...files("old").slice(-24), ...files("new")]);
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

describe("a commit in another checkout (ADR-0936)", () => {
  it("is held for what that checkout shows, once for each, and leaves its own unlooked at", async () => {
    look.others = { "/side": ["apps/s.ts"], "/clone": ["apps/c.ts"] };
    look.changed = ["apps/own.ts"];
    const [side, clone] = [commitIn("/side"), commitIn("/clone")];
    const writes = await at([side, side, clone], waiting, after(1));
    expect(selectors(writes)).toEqual([
      side,
      { kind: "write", paths: ["apps/s.ts"] },
      side,
      clone,
      { kind: "write", paths: ["apps/c.ts"] },
    ]);
    expect(look.looks).toBe(0);
    expect(writes.uncheckedCommit).toBe(false);
    // What was written in the session's own checkout is still to be looked for.
    expect(writes.after(waiting, given)).toEqual(waiting);
    // Beside a commit of its own, each is held for its own files.
    expect(selectors(await at([commit, side], waiting, after(1)))).toEqual([
      commit,
      { kind: "write", paths: ["apps/own.ts"] },
      side,
      { kind: "write", paths: ["apps/s.ts"] },
    ]);
  });

  it("is held for every rule for editing and counted unchecked when that checkout cannot be read", async () => {
    look.others = { "/side": null };
    const writes = await at([commitIn("/side")], EMPTY_TERMINAL_KNOWLEDGE_SESSION, start);
    expect(selectors(writes)[1]).toEqual({ kind: "write", paths: [], possible: true });
    expect(writes.uncheckedCommit).toBe(true);
  });

  it("holds no possible write for a commit none of the project's rules govern", async () => {
    const elsewhere = commitIn("/another-project");
    const writes = await at([possible, elsewhere], EMPTY_TERMINAL_KNOWLEDGE_SESSION, start);
    expect(selectors(writes)).toEqual([{ kind: "read", paths: [] }, elsewhere]);
    expect(
      writes.after(EMPTY_TERMINAL_KNOWLEDGE_SESSION, given).committedElsewhere,
    ).toBeUndefined();
  });

  it("looks there at the next call when the same command may have written it", async () => {
    look.others = { "/side": [] };
    const both = await at([possible, commitIn("/side")], EMPTY_TERMINAL_KNOWLEDGE_SESSION, start);
    expect(selectors(both)[0]).toBe(possible);
    // A denied command did not run.
    const none = both.after(EMPTY_TERMINAL_KNOWLEDGE_SESSION, { ...given, denied: true });
    expect(none.committedElsewhere).toBeUndefined();
    const left = both.after({ ...EMPTY_TERMINAL_KNOWLEDGE_SESSION, delivered: held }, given);
    expect(left.committedElsewhere).toEqual({ since: start.toISOString(), directories: ["/side"] });
    expect(left.unprovenWrites).toEqual({ since: start.toISOString() });

    look.elsewhere.files = [{ path: "apps/s.ts", at: start.getTime() }];
    const next = await at([read], left, after(1));
    expect(next.written).toEqual({ kind: "written", paths: ["apps/s.ts"] });
    expect(next.found.map(({ path }) => path)).toEqual(["apps/s.ts"]);
    expect(next.after(left, given).committedElsewhere).toBeUndefined();
    for (const answer of [
      { ...given, denied: true },
      { ...given, writtenRulesLeft: true },
    ])
      expect(next.after(left, answer).committedElsewhere).toEqual(left.committedElsewhere);
  });

  it("holds a commit in a directory not made yet, looks there next, and counts a failed look once", async () => {
    const writes = await at([commitIn("/unmade")], EMPTY_TERMINAL_KNOWLEDGE_SESSION, start);
    expect(selectors(writes)[1]).toEqual({ kind: "write", paths: [], possible: true });
    // The next call's look tells whether it went unchecked.
    expect(writes.uncheckedCommit).toBe(false);
    const left = writes.after(EMPTY_TERMINAL_KNOWLEDGE_SESSION, given);
    expect(left.committedElsewhere?.directories).toEqual(["/unmade"]);
    look.elsewhere.unseen = ["/unmade"];
    const failed = await at([read], left, after(1));
    expect(failed.uncheckedCommit).toBe(true);
    expect(failed.after(left, given).committedElsewhere).toBeUndefined();
    // A held call counts nothing, so its repeat looks again.
    expect(failed.after(left, { ...given, denied: true }).committedElsewhere).toEqual(
      left.committedElsewhere,
    );
  });

  it("brings the rules for what one directory shows beside another that is gone", async () => {
    const left: TerminalKnowledgeSession = {
      ...EMPTY_TERMINAL_KNOWLEDGE_SESSION,
      committedElsewhere: { since: start.toISOString(), directories: ["/gone", "/side"] },
    };
    look.elsewhere = {
      files: [{ path: "apps/s.ts", at: start.getTime() }],
      unseen: ["/gone"],
    };
    const next = await at([read], left, after(1));
    expect(next.written).toEqual({ kind: "written", paths: ["apps/s.ts"] });
    expect(next.uncheckedCommit).toBe(true);
    // Rules that did not fit keep the directory that answers, so the gone one is counted once.
    expect(next.after(left, { ...given, writtenRulesLeft: true }).committedElsewhere).toEqual({
      since: start.toISOString(),
      directories: ["/side"],
    });
    expect(next.after(left, given).committedElsewhere).toBeUndefined();
  });
});

describe("a program that may commit what earlier commands wrote (ADR-1067)", () => {
  /** A rule for editing one folder, held as the ID a read named it by. */
  const inFolder: KnowledgeRuleProfile = {
    ...edit,
    ruleId: `rule_${"f".repeat(24)}`,
    contentHash: `sha256:${"f".repeat(64)}`,
    scope: { ...edit.scope, paths: ["web/**"] },
  };
  const next = (
    trigger: KnowledgeDeliveryTrigger,
    session: TerminalKnowledgeSession,
    now: Date,
    call: object = trigger,
  ) =>
    readShellWrites({
      executionRoot: "/repo",
      calls: [call] as never,
      triggers: [trigger],
      session,
      rules: { rules: [edit, inFolder] },
      now,
    });
  const named = { ...waiting, delivered: held };

  it("is looked at at once and held, though only a rule for some paths is awaited", async () => {
    look.changed = ["web/a.ts"];
    const writes = await next(possible, named, after(1));
    expect(look.looks).toBe(1);
    expect(writes.written).toEqual({ kind: "written", paths: ["web/a.ts"], held: true });
    // Held, it ran nothing: the same writes are looked at when it is repeated.
    const kept = writes.after(named, { denied: true, writtenRulesLeft: true, remembers: false });
    expect(kept.unprovenWrites).toEqual(named.unprovenWrites);
  });

  it("does not look for a read then, nor for a program once every rule for editing is held", async () => {
    look.changed = ["web/a.ts"];
    expect((await next(read, named, after(20_000))).written).toBeNull();
    const all = { ...named, delivered: { ...held, [inFolder.ruleId]: inFolder.contentHash } };
    expect((await next(possible, all, after(20_000))).written).toBeNull();
    expect(look.looks).toBe(0);
  });

  it("leaves a read unheld for the files a look finds", async () => {
    look.changed = ["web/a.ts"];
    expect((await next(read, waiting, after(10_000))).written).toEqual({
      kind: "written",
      paths: ["web/a.ts"],
    });
  });

  it("is held for what no look could see, and looks again only at the interval", async () => {
    look.changed = null;
    const failed = await next(possible, named, after(1));
    expect(failed.written).toEqual({ kind: "written", paths: [], unseen: true, held: true });
    const left = failed.after(named, given);
    expect(left.unprovenWrites?.lookedAt).toBe(after(1).toISOString());
    expect((await next(possible, left, after(2))).written).toEqual(failed.written);
    expect(look.looks).toBe(1);
    await next(possible, left, after(10_001));
    expect(look.looks).toBe(2);
  });

  it("is held after an emptying for the files the session wrote before it", async () => {
    const { unprovenWrites: _none, ...proven } = named;
    const emptied = emptiedKnowledgeSession({ ...proven, writtenPaths: ["web/a.ts"] }, start);
    expect((await next(possible, emptied, after(1))).written).toEqual({
      kind: "written",
      paths: ["web/a.ts"],
      held: true,
    });
  });

  it("is looked for in each other checkout it ran in, at the next call", async () => {
    look.others = { "/side": [] };
    const call = { ...possible, directories: ["/side", "/another-project"] };
    const ran = await next(possible, EMPTY_TERMINAL_KNOWLEDGE_SESSION, start, call);
    const denied = { ...given, denied: true };
    expect(ran.after(EMPTY_TERMINAL_KNOWLEDGE_SESSION, denied).committedElsewhere).toBeUndefined();
    const left = ran.after(EMPTY_TERMINAL_KNOWLEDGE_SESSION, given);
    expect(left.committedElsewhere).toEqual({ since: start.toISOString(), directories: ["/side"] });
    look.elsewhere = { files: [{ path: "web/b.ts", at: 1 }], unseen: [] };
    expect((await next(possible, left, after(1))).written).toMatchObject({
      paths: ["web/b.ts"],
      held: true,
    });
  });
});
