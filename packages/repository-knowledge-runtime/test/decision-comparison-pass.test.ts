import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
import { testNow } from "./utc-day-clock.js";

vi.mock("../src/instruction-capture-assessment.js", async (original) =>
  (await import("./decision-comparison-model.js")).scriptedAssessment(original),
);

beforeEach(resetModel);
afterEach(() => vi.unstubAllEnvs());

const blob = (root: string, content: string) =>
  execFileSync("git", ["-C", root, "hash-object", "-w", "--stdin"], {
    encoding: "utf8",
    input: content,
  }).trim();

const ask = (root: string, path: string, content: string) => {
  const requestedAt = new Date(testNow()).toISOString();
  const named = { checkout: root, path, blob: blob(root, content), requestedAt };
  inStore(root, (store) => store.request(named));
};

const day = (at: Date) => at.toISOString().slice(0, 10);
const nextDay = (at: Date) =>
  new Date(Date.parse(`${day(at)}T00:00:00.000Z`) + 24 * 60 * 60_000).toISOString();

describe("comparing merged decision records (ADR-0930)", () => {
  it("names a difference only after a second answer", async () => {
    const { root, pass } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    const oneCall = { oneCall: true };
    // The oldest record has nothing older; it settles without a call once its turn comes.
    expect(await pass(oneCall)).toMatchObject({ calls: 1, openBacklog: 2, ended: "time_spent" });
    expect(states(root)).toEqual([[OLDER, "picked"]]);
    await pass(oneCall);
    expect(states(root)).toEqual([[OLDER, "differs_once"]]);
    await pass(oneCall);
    expect(states(root)).toEqual([[OLDER, "differs"]]);
    expect(await pass()).toMatchObject({ calls: 0, openBacklog: 0, ended: "none_due" });
    expect(model.asked).toEqual([
      "older_decision_pick",
      "older_decision_judge",
      "older_decision_confirm",
    ]);
  });

  it("asks on until nothing is due, and rests after every answer that another call follows", async () => {
    const { root, pass, rests } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    expect(await pass()).toEqual({
      calls: 3,
      backlogCalls: 3,
      failed: 0,
      noGap: 0,
      openRequested: 0,
      openBacklog: 0,
      ended: "none_due",
      deferral: null,
      resumeAt: null,
    });
    expect(states(root)).toEqual([[OLDER, "differs"]]);
    // The third rest comes before the oldest record, which then needs no call.
    expect(rests).toEqual([4_000, 4_000, 4_000]);
  });

  it("does not name a difference the second answer denies", async () => {
    model.confirm = "same";
    const { root, pass } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    await pass();
    expect(states(root)).toEqual([[OLDER, "same"]]);
  });

  it("asks nothing about a change the header declares", async () => {
    const declared = newerRecord.replace(
      "Decision date",
      "Amends: [ADR-0001](0001-wait.md)\nDecision date",
    );
    const { pass } = await setup({ [OLDER]: olderRecord, [NEWER]: declared });
    expect(await pass()).toMatchObject({ calls: 0, openBacklog: 0 });
    expect(model.asked).toEqual([]);
  });

  it("asks a pair again once the older record's decision changed", async () => {
    const { f, root, pass } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    await pass();
    await f.write(OLDER, olderRecord.replace("ten minutes", "nine minutes"));
    await f.commit("docs: change the wait");
    model.judge = "same";
    await pass();
    expect(states(root)).toEqual([[OLDER, "same"]]);
  });

  it("keeps a failed question open with its reason, and says when to ask it again", async () => {
    const { root, pass, later, now, rests } = await setup({
      [OLDER]: olderRecord,
      [NEWER]: newerRecord,
    });
    model.status = "failed";
    const failed = await pass();
    expect(failed).toMatchObject({ calls: 1, failed: 1, openBacklog: 1, ended: "none_due" });
    expect(rests).toEqual([30_000]);
    expect(Date.parse(failed.resumeAt!)).toBeGreaterThan(now().getTime());
    expect(await pass()).toMatchObject({ calls: 0, resumeAt: failed.resumeAt });
    expect(inStore(root, (store) => store.comparisons())).toMatchObject([
      { path: OLDER, reason: null },
      { path: NEWER, reason: "provider_call_failed", failures: 1, unmeasuredCalls: 1 },
    ]);
    model.status = "assessed";
    later(Date.parse(failed.resumeAt!) - now().getTime());
    expect(await pass()).toMatchObject({ calls: 3, failed: 0, openBacklog: 0 });
  });

  it("asks again while no gap is free, until the pass's time is spent", async () => {
    const { root, pass, rests, now } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    model.status = "deferred";
    // Five minutes hold a hundred rests of three seconds.
    expect(await pass()).toMatchObject({
      calls: 0,
      noGap: 100,
      openBacklog: 2,
      ended: "time_spent",
    });
    expect(new Set(rests)).toEqual(new Set([3_000]));
    // A refused call spends nothing of the day.
    expect(inStore(root, (store) => store.callsOn(day(now()), "backlog"))).toBe(0);
    expect(model.asked).toEqual([]);
  });

  it("ends at once on a reason a gap does not end, and names it", async () => {
    const { pass, rests } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    Object.assign(model, { status: "deferred", deferral: "knowledge_provider_paused" });
    expect(await pass()).toMatchObject({
      calls: 0,
      noGap: 0,
      openBacklog: 2,
      ended: "deferred",
      deferral: "knowledge_provider_paused",
    });
    expect(rests).toEqual([]);
  });

  it("asks nothing once the day's calls are spent, and says when the next day's come", async () => {
    const { root, pass, now } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    inStore(root, (store) => {
      for (let call = 0; call < 239; call += 1) store.noteCall(day(now()), "backlog");
    });
    // The call the day still has is made, and the lane of merged records is spent.
    expect(await pass()).toMatchObject({
      calls: 1,
      backlogCalls: 1,
      openBacklog: 2,
      ended: "budget_spent",
      resumeAt: nextDay(now()),
    });
    // A requested decision still has the rest of the day.
    ask(root, "docs/specs/decisions/0003-new.md", record("0003", "New", NEWER_WORDS));
    const requested = await pass();
    expect(requested).toMatchObject({ backlogCalls: 0, openRequested: 0, ended: "budget_spent" });
    expect(requested.calls).toBeGreaterThan(0);
  });

  it("lets requests spend the whole day's calls, and merged records none of theirs meanwhile", async () => {
    const { root, pass, now } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    const spend = (lane: string, calls: number) =>
      inStore(root, (store) => {
        for (let call = 0; call < calls; call += 1) store.noteCall(day(now()), lane);
      });
    ask(root, "docs/specs/decisions/0003-new.md", record("0003", "New", NEWER_WORDS));
    // More than half of the day went to requests, and one call is left.
    spend("requested", 379);
    spend("backlog", 100);
    expect(await pass()).toMatchObject({
      calls: 1,
      backlogCalls: 0,
      openRequested: 1,
      openBacklog: 2,
      ended: "budget_spent",
      resumeAt: nextDay(now()),
    });
    expect(model.shown[0]).toContain(NEWER_WORDS);
    // No lane has a call beyond the day's.
    expect(await pass()).toMatchObject({ calls: 0, ended: "budget_spent" });
  });

  it("starts no further call once the resident stops, and keeps the answers it has", async () => {
    const { root, pass } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    const resident = new AbortController();
    expect(
      await pass({ signal: resident.signal, whileResting: () => resident.abort() }),
    ).toMatchObject({ calls: 1, ended: "stopped" });
    expect(states(root)).toEqual([[OLDER, "picked"]]);
  });

  it("compares nothing in a repository without a decision record", async () => {
    const { pass } = await setup({ "docs/specs/notes.md": "# Notes\n\nNothing decided.\n" });
    expect(await pass()).toMatchObject({ calls: 0, openBacklog: 0, ended: "no_records" });
  });
});

describe("comparing a decision a checkout just wrote (ADR-0930)", () => {
  it("answers a request in one pass, before any merge, and drops it once merged", async () => {
    const { f, root, pass } = await setup({ [OLDER]: olderRecord });
    expect(await pass()).toMatchObject({ calls: 0, openRequested: 0, openBacklog: 0 });
    const request = { checkout: root, path: NEWER, blob: blob(root, newerRecord) };
    const requestedAt = new Date(testNow()).toISOString();
    inStore(root, (store) => store.request({ ...request, requestedAt }));
    expect(await pass()).toMatchObject({ calls: 3, openRequested: 0 });
    expect(states(root)).toEqual([[OLDER, "differs"]]);
    expect(inStore(root, (store) => store.requests())).toHaveLength(1);
    await f.write(NEWER, newerRecord);
    await f.commit("docs: limit the wait");
    expect(await pass()).toMatchObject({ calls: 0, openRequested: 0, openBacklog: 0 });
    expect(inStore(root, (store) => store.requests())).toEqual([]);
    // The merged record keeps the answer its draft got.
    expect(await pass()).toMatchObject({ calls: 0, openRequested: 0, openBacklog: 0 });
  });

  it.each(["a remote", "no remote"])(
    "holds a decision committed on a branch of the main checkout as not merged, with %s",
    async (remote) => {
      const { f, root, pass, backLinks } = await setup({ [OLDER]: olderRecord });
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
      expect(await pass()).toMatchObject({ calls: 3, openRequested: 0 });
      expect(states(root)).toEqual([[OLDER, "differs"]]);
      // Its author is still to be told, and the merged record gets no line for a draft.
      expect(inStore(root, (store) => store.requests())).toHaveLength(1);
      expect(await backLinks()).toMatchObject({ appliedCount: 0 });
      expect(await f.read(OLDER)).toBe(olderRecord);
      expect(await pass()).toMatchObject({ calls: 0, openRequested: 0, openBacklog: 0 });

      git("switch", "-q", base);
      git("merge", "-q", "--ff-only", "limit");
      if (remote === "a remote") {
        // A commit on the local default branch is not merged before it is pushed.
        expect(await pass()).toMatchObject({ calls: 0 });
        expect(inStore(root, (store) => store.requests())).toHaveLength(1);
        git("update-ref", `refs/remotes/origin/${base}`, "HEAD");
      }
      await pass();
      expect(inStore(root, (store) => store.requests())).toEqual([]);
      expect(await backLinks()).toMatchObject({ appliedCount: 1 });
    },
  );

  it("compares eight older records in one pass, so its answer can come before a merge", async () => {
    const older = Object.fromEntries(
      Array.from({ length: 8 }, (_, index) => {
        const adr = String(index + 1).padStart(4, "0");
        return [`docs/specs/decisions/${adr}-wait.md`, record(adr, "Wait", OLDER_WORDS)];
      }),
    );
    const { root, pass } = await setup(older);
    const newest = record("0009", "Limit", NEWER_WORDS);
    const path = "docs/specs/decisions/0009-limit.md";
    const requestedAt = new Date(testNow()).toISOString();
    inStore(root, (store) =>
      store.request({ checkout: root, path, blob: blob(root, newest), requestedAt }),
    );
    // One pick, two judges of at most five records, and a second answer for each of the eight.
    const answered = await pass();
    expect(answered.calls - answered.backlogCalls).toBe(11);
    expect(answered.openRequested).toBe(0);
    expect(model.shown[0]).toContain(NEWER_WORDS);
  });

  it("asks about a record that still stands in its checkout before one that was renamed", async () => {
    const { f, root, pass } = await setup({ [OLDER]: olderRecord });
    const at = (minutes: number) => new Date(testNow() + minutes * 60_000).toISOString();
    const renamed = record("0003", "Draft", "A caller waits two minutes on every host.");
    const named = (path: string, content: string, requestedAt: string) =>
      inStore(root, (store) =>
        store.request({ checkout: root, path, blob: blob(root, content), requestedAt }),
      );
    named("docs/specs/decisions/0003-draft.md", renamed, at(-10));
    named(NEWER, newerRecord, at(0));
    await f.write(NEWER, newerRecord);
    expect(await pass()).toMatchObject({ openRequested: 0 });
    const picks = model.shown.filter((_, index) => model.asked[index] === "older_decision_pick");
    expect(picks.map((shown) => shown.includes(NEWER_WORDS))).toEqual([true, false]);
  });

  it("ends a pass a request arrives in, so the next one asks about it first", async () => {
    const { root, pass } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    const newest = "A caller waits two minutes on every host.";
    const whileResting = () =>
      ask(root, "docs/specs/decisions/0003-new.md", record("0003", "New", newest));
    expect(await pass({ whileResting })).toMatchObject({ calls: 1, ended: "request_arrived" });
    // Asked again with the same bytes in every rest, it does not end the pass that read it.
    expect(await pass({ whileResting })).toMatchObject({ openRequested: 0, ended: "none_due" });
    expect(model.shown[1]).toContain(newest);
  });

  it("drops a request whose bytes or checkout are gone", async () => {
    const { root, pass } = await setup({ [OLDER]: olderRecord });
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
    expect(await pass()).toMatchObject({ calls: 0, openRequested: 0, openBacklog: 0 });
    expect(inStore(root, (store) => store.requests())).toEqual([]);
  });

  it("keeps a request when Git was stopped before it could answer", async () => {
    const { f, root, pass } = await setup({ [OLDER]: olderRecord });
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
      `#!/bin/sh\ncase " $* " in *" cat-file --batch "*) kill -9 $$ ;; esac\nexec "${git}" "$@"\n`,
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    await expect(pass()).rejects.toThrow();
    vi.unstubAllEnvs();
    expect(inStore(root, (store) => store.requests())).toHaveLength(1);
    expect(await pass()).toMatchObject({ calls: 3, openRequested: 0 });
  });
});

describe("the line a found difference writes (ADR-0930)", () => {
  const compared = async (newer = newerRecord) => {
    const run = await setup({ [OLDER]: olderRecord, [NEWER]: newer });
    await run.pass();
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

describe("a pass against a real provider (ADR-0930)", () => {
  it("reaches the provider under a well-formed run identity, and records its failure", async () => {
    model.live = true;
    const { f, root, pass } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    // The fixture provider knows no such task, so the call fails after it arrived.
    expect(await pass()).toMatchObject({ calls: 1, failed: 1, deferral: null, ended: "none_due" });
    expect((await f.providerCalls()).map(({ task }) => task)).toContain("older_decision_pick");
    expect(inStore(root, (store) => store.comparisons())).toContainEqual(
      expect.objectContaining({ path: NEWER, reason: "provider_call_failed" }),
    );
  });
});
