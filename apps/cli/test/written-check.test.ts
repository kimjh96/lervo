import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { WrittenFile } from "@lervo/repository-knowledge";
import {
  readWrittenRecord,
  type OwnerRuleTurnAsk,
  type WrittenRule,
} from "@lervo/repository-knowledge-runtime";
import { acquireSqliteFileLock, isSqliteLockContention } from "@lervo/sqlite-connection";
import { afterEach, describe, expect, it, vi } from "vitest";

import { checkWrittenCommits, type WrittenCheckPorts } from "../src/written-check.js";
import type { NewCommit } from "../src/written-commit-files.js";

/** Whether a change of the record waits for its lock without end, instead of the check's own bound. */
const staged = vi.hoisted(() => ({ waitsWithoutEnd: false }));
vi.mock("@lervo/repository-knowledge-runtime", async (original) => {
  const real = await original<typeof import("@lervo/repository-knowledge-runtime")>();
  const updateWrittenRecord: typeof real.updateWrittenRecord = (root, checkout, change, options) =>
    real.updateWrittenRecord(
      root,
      checkout,
      change,
      staged.waitsWithoutEnd ? { waitMs: Number.POSITIVE_INFINITY } : options,
    );
  return { ...real, updateWrittenRecord };
});

const roots: string[] = [];
afterEach(async () => {
  staged.waitsWithoutEnd = false;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const RULE: WrittenRule = {
  ruleId: "rule_values",
  text: "# Name values\n\nDo not embed literals in logic.",
  paths: new Set(["a.ts"]),
};
const file = (path: string, line = "wait(500);"): WrittenFile => ({
  path,
  diff: `diff --git a/${path} b/${path}\n@@ -0,0 +1 @@\n+${line}\n`,
});
const literal = {
  rule: 0,
  file: 0,
  quote: "wait(500)",
  ruleWords: "Do not embed literals",
  reason: "500 is a literal.",
};
const finds: OwnerRuleTurnAsk = async ({ stage }) => ({
  status: "answered",
  value:
    stage === "judge"
      ? { schemaVersion: 1, breaks: [literal] }
      : { schemaVersion: 1, reason: "It is.", verdict: "break" },
});

/** A checkout whose HEAD, commits, and time the test moves, with everything outside it faked. */
async function checkout() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-written-check-"));
  roots.push(root);
  const state = {
    head: "base" as string | null,
    commits: [] as NewCommit[],
    reached: null as Date | null,
    since: null as Date | null,
    now: new Date("2026-12-25T10:00:00.000Z"),
    ask: finds,
    opened: [] as unknown[][],
    listed: 0,
  };
  const ports: WrittenCheckPorts = {
    openAsk: async (...input) => {
      state.opened.push(input);
      return { judge: { provider: "claude", model: "sonnet" }, ask: (call) => state.ask(call) };
    },
    head: async () => state.head,
    reached: async () => state.reached,
    commits: async (_root, since) => {
      state.listed += 1;
      state.since = since;
      return state.commits;
    },
    files: async () => [file("a.ts")],
    rules: async () => [RULE],
    now: () => state.now,
    clock: () => 1_000,
  };
  const input = {
    evidenceRoot: root,
    executionRoot: root,
    provider: "claude" as const,
    providerSessionId: "session-1",
  };
  const check = (changed: Partial<WrittenCheckPorts> = {}) =>
    checkWrittenCommits(input, { ...ports, ...changed });
  const wrote = (...hashes: string[]) => {
    state.commits = hashes.map((hash) => ({ hash, previous: "base", branch: "side" }));
    state.head = hashes.at(-1)!;
  };
  return { root, state, check, wrote, record: async () => (await readWrittenRecord(root, root))! };
}

describe("the check of what a checkout's commits wrote (ADR-0968)", () => {
  it("judges nothing a checkout held when first seen, and calls no model while HEAD stands", async () => {
    const { state, check, record } = await checkout();
    expect(await check()).toBe("first_look");
    for (let at = 0; at < 3; at += 1) expect(await check()).toBe("nothing_new");
    expect([state.listed, state.opened]).toEqual([0, []]);
    expect(await record()).toMatchObject({ head: "base", commits: [], breaks: [] });
  });

  it("judges at its first look what was committed there since the session reached it (ADR-1156)", async () => {
    const { state, check, wrote, record } = await checkout();
    state.reached = new Date("2026-12-25T09:50:00.000Z");
    wrote("one", "two");
    expect(await check()).toBe("finished");
    expect(state.since).toEqual(state.reached);
    expect(await record()).toMatchObject({
      head: "two",
      commits: [
        { hash: "one", state: "done" },
        { hash: "two", state: "done" },
      ],
    });
    expect((await record()).breaks).toHaveLength(1);
    expect(await check()).toBe("nothing_new");
  });

  it("records no first look when Git cannot list those commits, so the next one judges them", async () => {
    const { root, state, check, wrote } = await checkout();
    state.reached = new Date("2026-12-25T09:50:00.000Z");
    wrote("one");
    const silent = () => Promise.reject(new Error("Git gave no answer."));
    expect(await check({ commits: silent })).toBe("commits_unknown");
    expect(await readWrittenRecord(root, root)).toBeNull();
    expect(await check()).toBe("finished");
  });

  it("records no first look while the notes of the session's checkouts cannot be read", async () => {
    const { root, check, wrote } = await checkout();
    wrote("one");
    const damaged = () => Promise.reject(new Error("Damaged notes."));
    await expect(check({ reached: damaged })).rejects.toThrow("Damaged notes.");
    expect(await readWrittenRecord(root, root)).toBeNull();
  });

  it("records the break of a new commit once, with its place and rule", async () => {
    const { root, state, check, wrote, record } = await checkout();
    await check();
    wrote("c1");
    expect(await check()).toBe("finished");
    expect(state.opened).toEqual([["claude", 1_000 + 180_000, "balanced"]]);
    expect(await record()).toMatchObject({
      head: "c1",
      commits: [{ hash: "c1", state: "done", unread: false }],
      breaks: [
        { ruleId: RULE.ruleId, path: "a.ts", quote: "wait(500)", commit: "c1", branch: "side" },
      ],
    });
    expect(await check()).toBe("nothing_new");
    const calls = await readFile(
      resolve(root, ".lervo/state/knowledge/judgment-calls/2026-12-25.jsonl"),
      "utf8",
    );
    expect(calls.match(/"source":"written_check"/gu)).toHaveLength(2);
  });

  it("takes its look's time before HEAD, so a commit made meanwhile is seen next", async () => {
    const { state, check, record } = await checkout();
    const looked = state.now.toISOString();
    await check({
      head: async () => {
        state.now = new Date(state.now.getTime() + 60_000);
        return "base";
      },
    });
    expect((await record()).lookedAt).toBe(looked);
  });

  it("judges one commit once when two hooks look at the same time", async () => {
    const { state, check, wrote, record } = await checkout();
    await check();
    wrote("c1");
    // How long the disk takes must not decide this: neither check gives way to the other.
    staged.waitsWithoutEnd = true;
    // Both have read the record, and seen the commit as new, before either claims it.
    let looking = 0;
    let bothLook!: () => void;
    const both = new Promise<void>((done) => (bothLook = done));
    const commits = async () => {
      looking += 1;
      if (looking === 2) bothLook();
      await both;
      return state.commits;
    };
    const results = await Promise.all([check({ commits }), check({ commits })]);
    expect(results.sort()).toEqual(["finished", "nothing_new"]);
    expect(state.opened).toHaveLength(1);
    expect((await record()).breaks).toHaveLength(1);
  });

  it("leaves a commit to the next check when the record stays locked", async () => {
    const { root, state, check, wrote, record } = await checkout();
    await check();
    const before = await record();
    wrote("c1");
    // The lock the first check left beside the record.
    const locks = (await readdir(root, { recursive: true })).filter((name) =>
      name.endsWith(".lock"),
    );
    expect(locks).toHaveLength(1);
    const release = await acquireSqliteFileLock(resolve(root, locks[0]!));
    try {
      await expect(check()).rejects.toSatisfy(isSqliteLockContention);
    } finally {
      release();
    }
    expect(state.opened).toEqual([]);
    expect(await record()).toEqual(before);
    expect(await check()).toBe("finished");
    expect((await record()).commits).toMatchObject([{ hash: "c1", state: "done" }]);
  });

  it("opens no provider for commits that wrote nothing a rule covers", async () => {
    const { state, check, wrote, record } = await checkout();
    await check();
    wrote("c1", "c2");
    await check({ files: async (_root, { hash }) => (hash === "c1" ? [] : [file("b.md")]) });
    expect(state.opened).toEqual([]);
    expect((await record()).commits).toMatchObject([
      { state: "done", unread: false },
      { state: "done", unread: false },
    ]);
  });

  it("tries a commit it could not read once more, then says it is unread", async () => {
    const cannot = async () => {
      throw new Error("not read");
    };
    for (const ports of [{ files: cannot }, { rules: cannot }]) {
      const { state, check, wrote, record } = await checkout();
      await check();
      wrote("c1");
      await check(ports);
      expect((await record()).commits).toMatchObject([{ state: "waiting", attempts: 1 }]);
      await check(ports);
      expect((await record()).commits).toMatchObject([{ state: "done", unread: true }]);
      expect(state.opened).toEqual([]);
    }
  });

  it("asks again only for the files whose call failed", async () => {
    const { state, check, wrote, record } = await checkout();
    const rules = async () => [{ ...RULE, paths: new Set(["a.ts", "b.ts"]) }];
    const big = "x".repeat(20_000);
    const files = async () => [file("a.ts"), file("b.ts", big)];
    const asked: string[][] = [];
    state.ask = async (call) => {
      if (call.stage === "check") return finds(call);
      const { untrustedFiles } = call.request as unknown as { untrustedFiles: { path: string }[] };
      asked.push(untrustedFiles.map(({ path }) => path));
      return asked.length === 1 ? { status: "failed", reason: "timeout" } : finds(call);
    };
    await check();
    wrote("c1");
    // Each file is a part of its own.
    await check({ rules, files: async () => [file("a.ts", big), (await files())[1]!] });
    expect((await record()).commits[0]).toMatchObject({ state: "waiting", only: ["a.ts"] });
    await check({ rules, files });
    expect(asked).toEqual([["a.ts"], ["b.ts"], ["a.ts"]]);
    expect(await record()).toMatchObject({
      commits: [{ state: "done", unchecked: { files: 0 } }],
      breaks: [{ path: "a.ts" }],
    });
  });

  it("leaves its look where it was when Git cannot say what is new", async () => {
    const { check, wrote, record } = await checkout();
    await check();
    wrote("c1");
    const commits = async () => {
      throw new Error("no log");
    };
    expect(await check({ commits })).toBe("commits_unknown");
    expect(await record()).toMatchObject({
      head: "base",
      unlistedSince: "2026-12-25T10:00:00.000Z",
    });
    expect(await check({ head: async () => null })).toBe("head_unknown");
    expect(await check()).toBe("finished");
    expect((await record()).unlistedSince).toBeUndefined();
  });
});
