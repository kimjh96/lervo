import { execFileSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  decisionTextHash,
  openDecisionComparisonStore,
  type DecisionComparisonStore,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runBackLinkStep } from "../src/back-link-step.js";
import {
  runDecisionComparisonStep,
  type DecisionComparisonLane,
} from "../src/decision-comparison-step.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";
import { testNow } from "./utc-day-clock.js";

type Verdict = "differs" | "same";
/** A scripted model: what it answers to each question, and every question it was asked. */
const model = vi.hoisted(() => ({
  live: false,
  status: "assessed" as "assessed" | "failed" | "deferred",
  judge: "differs" as Verdict,
  confirm: "differs" as Verdict,
  asked: [] as string[],
}));
const OLDER_WORDS = "A caller waits ten minutes on every host.";
const NEWER_WORDS = "A caller waits one minute on every host.";

vi.mock("../src/instruction-capture-assessment.js", async (original) => {
  const actual = await original<typeof import("../src/instruction-capture-assessment.js")>();
  return {
    ...actual,
    runGovernedCaptureCall: async (input: Parameters<typeof actual.runGovernedCaptureCall>[0]) => {
      if (model.live) return actual.runGovernedCaptureCall(input);
      if (model.status === "deferred") return { status: "deferred", reason: "foreground" };
      const request = await input.request();
      const task = String(request.task);
      const { untrustedEntry } = request;
      model.asked.push(task);
      if (model.status === "failed") return { status: "failed" };
      const entry = untrustedEntry as { olderRecords: { document: string }[] | string[] };
      const found = (verdict: Verdict) => ({
        verdict,
        olderQuote: OLDER_WORDS,
        newQuote: NEWER_WORDS,
        why: "Two lengths for one wait.",
      });
      const value = task.endsWith("pick")
        ? { schemaVersion: 1, documents: entry.olderRecords }
        : task.endsWith("judge")
          ? {
              schemaVersion: 1,
              results: (entry.olderRecords as { document: string }[]).map(({ document }) => ({
                document,
                ...found(model.judge),
              })),
            }
          : { schemaVersion: 1, ...found(model.confirm) };
      return { status: "assessed", value, usage: { totalTokens: 100 } };
    },
  };
});

const fixtures: FreshnessFixture[] = [];
beforeEach(() => {
  Object.assign(model, {
    live: false,
    status: "assessed",
    judge: "differs",
    confirm: "differs",
    asked: [],
  });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const OLDER = "docs/specs/decisions/0001-wait.md";
const NEWER = "docs/specs/decisions/0002-limit.md";
const LINE = "Amended by: [ADR-0002](0002-limit.md)\n";
const PADDING = "The decision holds for every repository.\n".repeat(6);
const record = (adr: string, title: string, words: string, status = "accepted") =>
  `# ADR-${adr}: ${title}\n\nStatus: \`${status}\`\nDecision date: 2026-11-01\n\n## Decision\n\n${words}\n${PADDING}`;
const olderRecord = record("0001", "Wait", OLDER_WORDS);
const newerRecord = record("0002", "Limit", NEWER_WORDS);

async function setup(records: Record<string, string>) {
  const f = await freshnessFixture();
  fixtures.push(f);
  for (const [path, content] of Object.entries(records)) await f.write(path, content);
  await f.commit("docs: decisions");
  let now = new Date(testNow());
  const context = {
    storage: f.storage,
    provider: "claude" as const,
    signal: new AbortController().signal,
    liveWorkPending: async () => false,
    now: () => now,
  };
  return {
    f,
    root: f.storage.paths.repositoryRoot,
    later: (milliseconds: number) => (now = new Date(now.getTime() + milliseconds)),
    turn: (lane: DecisionComparisonLane = "backlog", upgradeWaiting = async () => false) =>
      runDecisionComparisonStep({ context, lane, upgradeWaiting }),
    backLinks: () =>
      runBackLinkStep({
        storage: f.storage,
        now: () => now,
        convergence: { state: "current" as const },
      }),
  };
}

function inStore<T>(root: string, use: (store: DecisionComparisonStore) => T): T {
  const store = openDecisionComparisonStore(root, "create", { now: new Date(testNow()) })!;
  try {
    return use(store);
  } finally {
    store.close();
  }
}

const states = (root: string) =>
  inStore(root, (store) =>
    store
      .pairs(decisionTextHash(newerRecord, "0002"))
      .map(({ older, state }) => [older, state] as const),
  );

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

  it("leaves a record alone while someone edits or deletes it", async () => {
    const { f, turn } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    await turn();
    await f.write(NEWER, newerRecord.replace("one minute", "two minutes"));
    expect(await turn()).toMatchObject({ status: "completed", calls: 0, open: 1 });
    await f.remove(NEWER);
    expect(await turn()).toMatchObject({ status: "completed", calls: 0, open: 1 });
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

  it("does not take a branch's change to a merged record for a merged decision", async () => {
    const { f, root, turn } = await setup({ [OLDER]: olderRecord, [NEWER]: newerRecord });
    execFileSync("git", ["-C", root, "switch", "-q", "-c", "longer"]);
    await f.write(NEWER, newerRecord.replace("one minute", "two minutes"));
    await f.commit("docs: wait longer");
    await turn();
    expect(inStore(root, (store) => store.decisionHashes()).has(NEWER)).toBe(false);
    expect(model.asked).toEqual([]);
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
