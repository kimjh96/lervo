import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import {
  inStore,
  LINE,
  NEWER,
  newerRecord,
  OLDER,
  olderRecord,
  record,
  setup,
  states,
} from "./decision-comparison-fixture.js";
import { model, NEWER_WORDS, OLDER_WORDS, resetModel } from "./decision-comparison-model.js";
import type { FreshnessFixture } from "./freshness-fixture.js";
import { testNow } from "./utc-day-clock.js";

vi.mock("../src/instruction-capture-assessment.js", async (original) =>
  (await import("./decision-comparison-model.js")).scriptedAssessment(original),
);

beforeEach(resetModel);
afterEach(() => vi.unstubAllEnvs());

describe("comparing merged decision records (ADR-0930)", () => {
  it("asks one question a cycle, and names a difference only after a second answer", async () => {
    const { root, turn } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    // The oldest record has nothing older; it settles without a call once its turn comes.
    expect(await turn()).toMatchObject({ status: "completed", calls: 1, open: 2, deferred: true });
    expect(states(root)).toEqual([[OLDER, "picked"]]);
    await turn();
    expect(states(root)).toEqual([[OLDER, "differs_once"]]);
    await turn();
    expect(states(root)).toEqual([[OLDER, "differs"]]);
    expect(await turn()).toMatchObject({ calls: 0, open: 0, deferred: false });
    expect(model.asked).toEqual([
      "older_decision_pick",
      "older_decision_judge",
      "older_decision_confirm",
    ]);
  });

  it("does not name a difference the second answer denies", async () => {
    model.confirm = "same";
    const { root, turn } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    for (let cycle = 0; cycle < 3; cycle += 1) await turn();
    expect(states(root)).toEqual([[OLDER, "same"]]);
  });

  it("asks nothing about a change the header declares", async () => {
    const declared = newerRecord.replace(
      "Decision date",
      "Amends: [ADR-0001](0001-wait.md)\nDecision date",
    );
    const { turn } = await setup({ [OLDER]: olderRecord, [NEWER]: declared });
    expect(await turn()).toMatchObject({ calls: 0, open: 0 });
    expect(model.asked).toEqual([]);
  });

  it("asks a pair again once the older record's decision changed", async () => {
    const { f, root, turn } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    for (let cycle = 0; cycle < 3; cycle += 1) await turn();
    await f.write(OLDER, olderRecord.replace("ten minutes", "nine minutes"));
    await f.commit("docs: change the wait");
    model.judge = "same";
    await turn();
    // The changed record is itself compared again; it is older than the other one.
    await turn();
    expect(states(root)).toEqual([[OLDER, "same"]]);
  });

  it("keeps a failed question open with its reason, and waits before asking again", async () => {
    const { root, turn, later } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    model.status = "failed";
    expect(await turn()).toMatchObject({ calls: 1, failed: 1, open: 2 });
    expect(await turn()).toMatchObject({ calls: 0, open: 1 });
    expect(inStore(root, (store) => store.comparisons())).toMatchObject([
      { path: OLDER, reason: null },
      { path: NEWER, reason: "provider_call_failed", failures: 1, unmeasuredCalls: 1 },
    ]);
    model.status = "assessed";
    later(6 * 60 * 1_000);
    expect(await turn()).toMatchObject({ calls: 1, failed: 0 });
  });

  it("spends nothing while admission defers it, an upgrade waits, or the day is spent", async () => {
    const { root, turn } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    model.status = "deferred";
    expect(await turn()).toMatchObject({ calls: 0, open: 2, deferred: true });
    model.status = "assessed";
    expect(await turn("backlog", async () => true)).toEqual({ status: "yielded" });
    const day = new Date(testNow()).toISOString().slice(0, 10);
    inStore(root, (store) => {
      for (let call = 0; call < 240; call += 1) store.noteCall(day, "backlog");
    });
    expect(await turn()).toMatchObject({ calls: 0, open: 2, deferred: true });
    expect(model.asked).toEqual([]);
  });

  it("compares nothing in a repository without a decision record", async () => {
    const { turn } = await setup({ "docs/specs/notes.md": "# Notes\n\nNothing decided.\n" });
    expect(await turn()).toEqual({ status: "no_records" });
  });
});

describe("comparing a decision a checkout just wrote (ADR-0930)", () => {
  const blob = (root: string, content: string) =>
    execFileSync("git", ["-C", root, "hash-object", "-w", "--stdin"], {
      encoding: "utf8",
      input: content,
    }).trim();

  it("answers a request in one cycle, before any merge, and drops it once merged", async () => {
    const { f, root, turn } = await setup({ [OLDER]: olderRecord });
    expect(await turn("requested")).toMatchObject({ calls: 0, open: 0 });
    const request = { checkout: root, path: NEWER, blob: blob(root, newerRecord) };
    const requestedAt = new Date(testNow()).toISOString();
    inStore(root, (store) => store.request({ ...request, requestedAt }));
    expect(await turn("requested")).toMatchObject({ calls: 3, open: 0 });
    expect(states(root)).toEqual([[OLDER, "differs"]]);
    expect(inStore(root, (store) => store.requests())).toHaveLength(1);
    await f.write(NEWER, newerRecord);
    await f.commit("docs: limit the wait");
    expect(await turn("requested")).toMatchObject({ calls: 0, open: 0 });
    expect(inStore(root, (store) => store.requests())).toEqual([]);
    // The merged record keeps the answer its draft got.
    expect(await turn()).toMatchObject({ calls: 0, open: 0 });
  });

  it.each(["a remote", "no remote"])(
    "holds a decision committed on a branch of the main checkout as not merged, with %s",
    async (remote) => {
      const { f, root, turn, backLinks } = await setup({ [OLDER]: olderRecord });
      const git = (...args: string[]) =>
        execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
      const base = git("branch", "--show-current");
      if (remote === "a remote") {
        git("remote", "add", "origin", "https://example.invalid/repository.git");
        git("update-ref", `refs/remotes/origin/${base}`, "HEAD");
      }
      git("switch", "-q", "-c", "limit");
      await f.write(NEWER, newerRecord);
      await f.commit("docs: limit the wait");
      const named = { checkout: root, path: NEWER, blob: git("rev-parse", `HEAD:${NEWER}`) };
      const requestedAt = new Date(testNow()).toISOString();
      inStore(root, (store) => store.request({ ...named, requestedAt }));
      expect(await turn("requested")).toMatchObject({ calls: 3, open: 0 });
      expect(states(root)).toEqual([[OLDER, "differs"]]);
      // Its author is still to be told, and the merged record gets no line for a draft.
      expect(inStore(root, (store) => store.requests())).toHaveLength(1);
      expect(await backLinks()).toMatchObject({ appliedCount: 0 });
      expect(await f.read(OLDER)).toBe(olderRecord);
      expect(await turn()).toMatchObject({ calls: 0, open: 0 });

      git("switch", "-q", base);
      git("merge", "-q", "--ff-only", "limit");
      if (remote === "a remote") {
        // A commit on the local default branch is not merged before it is pushed.
        expect(await turn("requested")).toMatchObject({ calls: 0 });
        expect(inStore(root, (store) => store.requests())).toHaveLength(1);
        git("update-ref", `refs/remotes/origin/${base}`, "HEAD");
      }
      await turn("requested");
      expect(inStore(root, (store) => store.requests())).toEqual([]);
      expect(await backLinks()).toMatchObject({ appliedCount: 1 });
    },
  );

  it("finishes the longest comparison in one cycle, so its answer can come before a merge", async () => {
    const older = Object.fromEntries(
      Array.from({ length: 8 }, (_, index) => {
        const adr = String(index + 1).padStart(4, "0");
        return [`docs/specs/decisions/${adr}-wait.md`, record(adr, "Wait", OLDER_WORDS)];
      }),
    );
    const { root, turn } = await setup(older);
    const newest = record("0009", "Limit", NEWER_WORDS);
    const path = "docs/specs/decisions/0009-limit.md";
    const requestedAt = new Date(testNow()).toISOString();
    inStore(root, (store) =>
      store.request({ checkout: root, path, blob: blob(root, newest), requestedAt }),
    );
    // One pick, two judges of at most five records, and a second answer for each of the eight.
    expect(await turn("requested")).toMatchObject({ calls: 11, open: 0, deferred: false });
  });

  it("asks about a record that still stands in its checkout before one that was renamed", async () => {
    const { f, root, turn } = await setup({ [OLDER]: olderRecord });
    const at = (minutes: number) => new Date(testNow() + minutes * 60_000).toISOString();
    const renamed = record("0003", "Draft", "A caller waits two minutes on every host.");
    const named = (path: string, content: string, requestedAt: string) =>
      inStore(root, (store) =>
        store.request({ checkout: root, path, blob: blob(root, content), requestedAt }),
      );
    named("docs/specs/decisions/0003-draft.md", renamed, at(-10));
    named(NEWER, newerRecord, at(0));
    await f.write(NEWER, newerRecord);
    expect(await turn("requested")).toMatchObject({ open: 0 });
    const picks = model.shown.filter((_, index) => model.asked[index] === "older_decision_pick");
    expect(picks.map((shown) => shown.includes(NEWER_WORDS))).toEqual([true, false]);
  });

  it("drops a request whose bytes or checkout are gone", async () => {
    const { root, turn } = await setup({ [OLDER]: olderRecord });
    const requestedAt = new Date(testNow()).toISOString();
    inStore(root, (store) => {
      store.request({ checkout: root, path: NEWER, blob: "0".repeat(40), requestedAt });
      store.request({
        checkout: "/gone/checkout",
        path: NEWER,
        blob: blob(root, newerRecord),
        requestedAt,
      });
    });
    expect(await turn("requested")).toMatchObject({ calls: 0, open: 0 });
    expect(inStore(root, (store) => store.requests())).toEqual([]);
  });

  it("keeps a request when Git was stopped before it could answer", async () => {
    const { f, root, turn } = await setup({ [OLDER]: olderRecord });
    const requestedAt = new Date(testNow()).toISOString();
    const named = blob(root, newerRecord);
    inStore(root, (store) =>
      store.request({ checkout: root, path: NEWER, blob: named, requestedAt }),
    );
    const git = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    const bin = resolve(f.directory, "stopped-git");
    await mkdir(bin);
    await writeFile(
      resolve(bin, "git"),
      `#!/bin/sh\ncase " $* " in *" cat-file blob "*) kill -9 $$ ;; esac\nexec "${git}" "$@"\n`,
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    expect(await turn("requested")).toMatchObject({ status: "failed" });
    vi.unstubAllEnvs();
    expect(inStore(root, (store) => store.requests())).toHaveLength(1);
    expect(await turn("requested")).toMatchObject({ calls: 3, open: 0 });
  });
});

describe("the line a found difference writes (ADR-0930)", () => {
  const compared = async (newer = newerRecord) => {
    const run = await setup({ [OLDER]: olderRecord, [NEWER]: newer });
    for (let cycle = 0; cycle < 3; cycle += 1) await run.turn();
    return run;
  };

  it("names the newer decision in the older record once, and not again after a revert", async () => {
    const { f, backLinks } = await compared();
    expect(await backLinks()).toMatchObject({ status: "completed", appliedCount: 1 });
    expect(await f.read(OLDER)).toBe(olderRecord.replace("2026-11-01\n", `2026-11-01\n${LINE}`));
    await f.write(OLDER, olderRecord);
    await f.commit("docs: both hold");
    expect(await backLinks()).toMatchObject({ appliedCount: 0 });
    expect(await f.read(OLDER)).toBe(olderRecord);
  });

  it("writes nothing for a proposed decision or a pair kept as followable", async () => {
    const proposed = await compared(record("0002", "Limit", NEWER_WORDS, "proposed"));
    expect(await proposed.backLinks()).toMatchObject({ appliedCount: 0 });
    const kept = await compared();
    inStore(kept.root, (store) =>
      store.keep({
        older: OLDER,
        olderQuote: OLDER_WORDS,
        newQuote: NEWER_WORDS,
        recordPath: NEWER,
        reason: "two callers",
        keptAt: new Date(testNow()).toISOString(),
      }),
    );
    expect(await kept.backLinks()).toMatchObject({ appliedCount: 0 });
  });
});

describe("the comparison in the knowledge worker cycle (ADR-0930)", () => {
  const cycle = (f: FreshnessFixture) =>
    runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "decisions",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      maximumProviderCallsPerTurn: 1,
    });

  it("reaches the provider under a well-formed run identity, and records its failure", async () => {
    model.live = true;
    const { f, root } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    // The fixture provider knows no such task, so the call fails after it arrived.
    expect(await cycle(f)).toMatchObject({
      status: "processed",
      comparedRequests: { status: "completed", calls: 0 },
      comparedBacklog: { status: "completed", calls: 1, failed: 1 },
      freshness: { status: "completed" },
    });
    expect((await f.providerCalls()).map(({ task }) => task)).toContain("older_decision_pick");
    expect(inStore(root, (store) => store.comparisons())).toContainEqual(
      expect.objectContaining({ path: NEWER, reason: "provider_call_failed" }),
    );
  });

  it("keeps the cycle going when the comparison itself throws", async () => {
    const { f } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    await f.write(".lervo/state/decision-comparisons.sqlite/blocked", "");
    expect(await cycle(f)).toMatchObject({
      status: "processed",
      comparedBacklog: { status: "failed" },
      freshness: { status: "completed" },
    });
  });
});
