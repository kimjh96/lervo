import { existsSync } from "node:fs";
import { chmod, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  documentFreshnessPolicy,
  loadRepositoryKnowledgePolicy,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  FRESHNESS_PREPARATION_CALLS_PER_TURN,
  prepareDocumentFreshness,
} from "../src/freshness-preparation.js";
import { COMMITTED_DOCUMENTS_UNREAD } from "../src/freshness-narrower-question.js";
import { boundFullCycleHold, type FullCycleHoldBound } from "../src/full-cycle-hold-bound.js";
import { listFreshnessCandidates, readFreshnessCycleState } from "../src/freshness-state-store.js";
import { makePreparationDue } from "./preparation-due.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";
import { pagedFinding, startDay } from "./freshness-paged-finding.js";
import { testNow } from "./utc-day-clock.js";

// The fixture repository stands in for the store's view; the route is tested with the store.
vi.mock("../src/knowledge-write-route.js", async (original) => ({
  ...(await original<typeof import("../src/knowledge-write-route.js")>()),
  readKnowledgeOwnerWriteRoute: async () => ({ route: "view" }),
}));

const observed = vi.hoisted(() => ({ times: 0, after: () => undefined as void }));
vi.mock("@lervo/repository-knowledge", async (original) => {
  const actual = await original<typeof import("@lervo/repository-knowledge")>();
  return {
    ...actual,
    observeDocumentFreshnessFindings: async (
      ...input: Parameters<typeof actual.observeDocumentFreshnessFindings>
    ) => {
      observed.times += 1;
      const observation = await actual.observeDocumentFreshnessFindings(...input);
      observed.after();
      return observation;
    },
  };
});

/** The reading of committed bytes, counted from 1, that Git does not answer. */
const committed = vi.hoisted(() => ({ reads: 0, unread: 0 }));
vi.mock("../src/committed-blob-hashes.js", async (original) => {
  const actual = await original<typeof import("../src/committed-blob-hashes.js")>();
  return {
    ...actual,
    readCommittedBlobHashes: async (...input: Parameters<typeof actual.readCommittedBlobHashes>) =>
      ++committed.reads === committed.unread ? null : actual.readCommittedBlobHashes(...input),
  };
});

const fixtures: FreshnessFixture[] = [];
afterEach(async () => {
  observed.after = () => undefined;
  Object.assign(committed, { reads: 0, unread: 0 });
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/** A finding of four pages, and the resident's reserved turns over it. */
async function reservedTurns(left = 150_000) {
  const { f } = await pagedFinding(left, (fixture) => void fixtures.push(fixture));
  return turnsOver(f);
}

/** Documents that each name a file whose content changed; the change needs no edit. */
async function changedParts(names: readonly string[]) {
  const f = await freshnessFixture(5);
  fixtures.push(f);
  for (const name of names) {
    await f.write(`src/${name}.ts`, `export const ${name} = 1;\n`);
    await f.write(`docs/specs/${name}.md`, `# Use\n\n\`src/${name}.ts\` holds the ${name} part.\n`);
  }
  await f.commit("add the parts");
  for (const name of names) {
    await f.write(`src/${name}.ts`, `export const ${name} = 2;\n`);
    await f.commit(`change the ${name} part`);
    await f.queueSuspicion(`docs/specs/${name}.md`, `src/${name}.ts`);
  }
  await f.plan(
    Object.fromEntries(
      names.map((name) => [`docs/specs/${name}.md`, { operation: "no_change_needed", hunks: [] }]),
    ),
  );
  return turnsOver(f);
}

/**
 * Documents that each name a file that moved: one finding each. The answer that no change is
 * needed is refused without a review call, because the name leads nowhere.
 */
async function movedParts(names: readonly string[], operation: "edit" | "no_change_needed") {
  const f = await freshnessFixture(5);
  fixtures.push(f);
  for (const name of names) {
    await f.write(`docs/old/${name}.md`, `# ${name}\n\nThe ${name} part.\n`);
    await f.write(`docs/specs/${name}.md`, `# Use\n\nRead \`docs/old/${name}.md\`.\n`);
  }
  await f.commit("add the parts");
  for (const name of names) {
    await f.git(["mv", `docs/old/${name}.md`, `docs/${name}.md`]);
    await f.commit(`move the ${name} part`);
    await f.queueSuspicion(`docs/specs/${name}.md`, `docs/old/${name}.md`);
  }
  const edited = (name: string) => ({
    operation: "edit" as const,
    hunks: [
      {
        before: `Read \`docs/old/${name}.md\`.`,
        after: `Read \`docs/${name}.md\`.`,
        evidencePaths: [`docs/${name}.md`],
      },
    ],
  });
  await f.plan(
    Object.fromEntries(
      names.map((name) => [
        `docs/specs/${name}.md`,
        operation === "edit" ? edited(name) : { operation, hunks: [] },
      ]),
    ),
  );
  return turnsOver(f);
}

function turnsOver(f: FreshnessFixture) {
  let at = testNow();
  let links = 0;
  let sources = 0;
  return {
    f,
    async turn(
      options: {
        calls?: number;
        shared?: number;
        mustYield?: () => Promise<boolean>;
        hold?: FullCycleHoldBound;
        live?: () => Promise<boolean>;
        signal?: AbortSignal;
        executable?: string;
      } = {},
    ) {
      // Two turns of the schedule pass, so this one is reserved for preparation.
      await makePreparationDue(f.root);
      at += 60_000;
      const now = new Date(at);
      const shared = { remaining: options.shared ?? 1 };
      const result = await prepareDocumentFreshness(
        {
          storage: f.storage,
          provider: "claude",
          executable: options.executable ?? f.executable,
          admissionDirectory: f.admissionDirectory,
          signal: options.signal ?? new AbortController().signal,
          liveWorkPending: options.live ?? (async () => false),
          now: () => now,
          providerQuantum: shared,
          ...(options.hold === undefined
            ? {}
            : {
                yieldToUpgrade: options.hold.mustAbandon,
                abandonCall: options.hold.mustAbandonCall,
              }),
        },
        options.calls ?? FRESHNESS_PREPARATION_CALLS_PER_TURN,
        options.hold ?? { mustYield: options.mustYield ?? (async () => false) },
      );
      return { result, shared: shared.remaining };
    },
    /** A commit that changes a file the document links, as other work does between two turns. */
    async moveLinkedDocument() {
      await f.write("docs/specs/linked.md", `# Linked\n\nWords ${++links}.\n`);
      await f.commit("change the linked document");
    },
    /** A commit that changes a file the finding is about, whose change every page set depends on. */
    async moveChangedSource() {
      const source = await f.read("src/p0.ts");
      await f.write("src/p0.ts", `${source}export const moved${++sources} = true;\n`);
      await f.commit("change a part");
    },
    /** A provider that takes the call and never answers, and what says that it has the call. */
    async silentProvider() {
      const executable = resolve(f.directory, "silent-claude");
      const asked = resolve(f.directory, "silent-claude-asked");
      await writeFile(
        executable,
        [
          "#!/bin/sh",
          `case "$*" in *--version*) exec "${f.executable}" "$@";; esac`,
          "request=$(cat)",
          // The probe that admits the provider is answered; only a real request is not.
          `case "$request" in *provider_cli_admission_probe*)`,
          `  printf '%s' "$request" | "${f.executable}" "$@"; exit;;`,
          "esac",
          `: > "${asked}"`,
          "exec sleep 120",
          "",
        ].join("\n"),
      );
      await chmod(executable, 0o700);
      return { executable, asked: () => existsSync(asked) };
    },
    states: async () => (await listFreshnessCandidates(f.root)).map((item) => item.state),
    calls: async () => (await f.providerCalls()).length,
  };
}

describe("the reserved freshness preparation of a resident turn (ADR-1025)", () => {
  it(
    "asks and reviews a finding of four pages in one turn, and takes the shared call",
    { timeout: 240_000 },
    async () => {
      const { f, turn, states, calls } = await reservedTurns();
      expect(await turn()).toMatchObject({
        result: {
          status: "completed",
          admittedCount: 1,
          candidateCount: 1,
          verifiedCount: 1,
          deferred: null,
          reviewDue: false,
        },
        shared: 0,
      });
      expect(await states()).toEqual(["verified"]);
      expect(await calls()).toBe(8);
      expect((await readFreshnessCycleState(f.root)).budget.tokensUsed).toBe(8 * 9_300);
    },
  );

  it(
    "settles a finding one call a turn although a linked document moves between the turns",
    { timeout: 480_000 },
    async () => {
      const { turn, moveLinkedDocument, states, calls } = await reservedTurns(1_000_000);
      // Four pages and their four reviews; no answer is asked again for a file nobody read.
      for (let count = 0; count < 8; count += 1) {
        await turn({ calls: 1 });
        await moveLinkedDocument();
      }
      expect(await states()).toEqual(["verified"]);
      expect(await calls()).toBe(8);
    },
  );

  it(
    "settles a finding whose changed source moves between turns, which one call a turn never does",
    { timeout: 480_000 },
    async () => {
      const { turn, moveChangedSource, states } = await reservedTurns(1_000_000);
      for (let count = 0; count < 9; count += 1) {
        await turn({ calls: 1 });
        await moveChangedSource();
      }
      expect(await states()).not.toContain("verified");
      // What is left to ask and review fits one or two turns, whatever the slow turns had reached.
      await turn();
      await turn();
      expect(await states()).toContain("verified");
    },
  );

  it(
    "leaves the review to a later turn when the cycle must give way",
    { timeout: 240_000 },
    async () => {
      const { turn, states, calls } = await reservedTurns();
      expect(await turn({ mustYield: async () => true })).toMatchObject({
        result: { candidateCount: 1, verifiedCount: 0, reviewDue: true },
        shared: 0,
      });
      expect([await states(), await calls()]).toEqual([["generated"], 4]);
      await turn();
      expect([await states(), await calls()]).toEqual([["verified"], 8]);
    },
  );

  it(
    "says why the review stopped when the calls run out inside it",
    { timeout: 240_000 },
    async () => {
      const { turn, states, calls } = await reservedTurns();
      expect(await turn({ calls: 6 })).toMatchObject({
        result: {
          candidateCount: 1,
          verifiedCount: 0,
          deferred: "knowledge_capacity_unavailable",
          reviewDue: true,
        },
        shared: 0,
      });
      expect([await states(), await calls()]).toEqual([["generated"], 6]);
    },
  );

  it("starts no review that today's token budget cannot pay", { timeout: 240_000 }, async () => {
    // Four pages of 9,300 leave less than one candidate's 30,000 of a day of 67,000.
    const { turn, states, calls } = await reservedTurns(67_000);
    expect(await turn()).toMatchObject({ result: { candidateCount: 1, reviewDue: false } });
    expect([await states(), await calls()]).toEqual([["generated"], 4]);
  });

  it.each([
    ["edit", (names: string[]) => movedParts(names, "edit")],
    ["no change", changedParts],
  ] as const)(
    "settles one finding after another from one observation while calls are left (%s)",
    { timeout: 240_000 },
    async (_answer, parts) => {
      const { f, turn } = await parts(["first", "second", "third"]);
      observed.times = 0;
      expect(await turn()).toMatchObject({
        result: {
          findingCount: 3,
          admittedCount: 3,
          candidateCount: 3,
          verifiedCount: 3,
          deferred: null,
          reviewDue: false,
        },
        shared: 0,
      });
      expect(observed.times).toBe(1);
      // Both calls about a document come before the first one about the next.
      const documents = (await f.providerCalls()).map((call) => call.document);
      expect(documents).toHaveLength(6);
      expect([0, 2, 4].every((at) => documents[at] === documents[at + 1])).toBe(true);
      expect(new Set(documents).size).toBe(3);
      // The last cycle counts what was open when it began: the one finding it settled itself.
      expect((await readFreshnessCycleState(f.root)).summary.staleCount).toBe(1);
    },
  );

  it("goes on to the next finding after an answer it refused", { timeout: 240_000 }, async () => {
    const { turn, states, calls } = await movedParts(["first", "second"], "no_change_needed");
    expect(await turn()).toMatchObject({
      result: { admittedCount: 2, candidateCount: 2, verifiedCount: 0, deferred: null },
    });
    expect([await states(), await calls()]).toEqual([["rejected", "rejected"], 2]);
  });

  it(
    "goes on from the review that an earlier turn left to the findings behind it",
    { timeout: 240_000 },
    async () => {
      const { turn, states, calls } = await changedParts(["first", "second", "third"]);
      expect(await turn({ mustYield: async () => true })).toMatchObject({
        result: { admittedCount: 1, verifiedCount: 0, reviewDue: true },
      });
      observed.times = 0;
      expect(await turn()).toMatchObject({
        result: { admittedCount: 2, verifiedCount: 3, deferred: null, reviewDue: false },
      });
      expect(observed.times).toBe(1);
      expect([await states(), await calls()]).toEqual([["verified", "verified", "verified"], 6]);
    },
  );

  it("starts no finding that the calls left could not settle", { timeout: 240_000 }, async () => {
    const { turn, states, calls } = await changedParts(["first", "second"]);
    expect(await turn({ calls: 3 })).toMatchObject({
      result: { admittedCount: 1, verifiedCount: 1, deferred: null },
    });
    expect([await states(), await calls()]).toEqual([["verified"], 2]);
    await turn();
    expect([await states(), await calls()]).toEqual([["verified", "verified"], 4]);
  });

  it("starts no next finding once a call was put off", { timeout: 240_000 }, async () => {
    const { f, turn, calls } = await changedParts(["first", "second"]);
    const { result } = await turn({ executable: resolve(f.directory, "no-such-claude") });
    expect(result).toMatchObject({ admittedCount: 1, candidateCount: 0 });
    expect(result).not.toMatchObject({ deferred: null });
    expect(await calls()).toBe(0);
  });

  it("starts no next finding when the cycle must give way", { timeout: 240_000 }, async () => {
    const { turn, states, calls } = await changedParts(["first", "second"]);
    let settled = 0;
    const mustYield = async () => settled++ > 0;
    expect(await turn({ mustYield })).toMatchObject({
      result: { admittedCount: 1, verifiedCount: 1 },
    });
    expect([await states(), await calls()]).toEqual([["verified"], 2]);
  });

  it(
    "asks about what it found although another repository waited past the bound while it read",
    { timeout: 240_000 },
    async () => {
      const { turn, states, calls } = await changedParts(["first", "second", "third"]);
      let clock = 0;
      const hold = boundFullCycleHold(
        { contended: async () => true, preempted: async () => false },
        () => clock,
      );
      observed.after = () => void (clock = 60 * 60_000);
      try {
        expect(await turn({ hold })).toMatchObject({
          result: { admittedCount: 3, verifiedCount: 3, deferred: null },
        });
        // The check ended, so the cycle gives way before its next step.
        expect(await hold.mustYield()).toBe(true);
      } finally {
        hold.end();
      }
      expect([await states(), await calls()]).toEqual([["verified", "verified", "verified"], 6]);
    },
  );

  it(
    "leaves every finding waiting, by name, when Git gave no committed bytes",
    { timeout: 240_000 },
    async () => {
      const { f, turn, states, calls } = await changedParts(["first", "second", "third"]);
      const before = await readFreshnessCycleState(f.root);
      committed.unread = 1;
      expect((await turn()).result).toEqual({
        status: "unavailable",
        reason: COMMITTED_DOCUMENTS_UNREAD,
      });
      // No summary says that nothing is stale, and no fence says that the stage is done.
      const { observationKey, summary } = await readFreshnessCycleState(f.root);
      expect([observationKey, summary]).toEqual([before.observationKey, before.summary]);
      expect(await calls()).toBe(0);
      expect(await turn()).toMatchObject({ result: { admittedCount: 3, verifiedCount: 3 } });
      expect([await states(), await calls()]).toEqual([["verified", "verified", "verified"], 6]);
    },
  );

  it(
    "says so and goes on in the next turn when Git fails after the first finding settled",
    { timeout: 240_000 },
    async () => {
      const { turn, states } = await changedParts(["first", "second", "third"]);
      // The first cycle asks, the second reviews, and the third looks for the next finding.
      committed.unread = 2;
      expect(await turn()).toMatchObject({
        result: { status: "completed", verifiedCount: 1, deferred: COMMITTED_DOCUMENTS_UNREAD },
      });
      await turn();
      expect(await states()).toEqual(["verified", "verified", "verified"]);
    },
  );

  it(
    "answers no later finding from what the turn read before its source moved",
    { timeout: 240_000 },
    async () => {
      const { f, turn, states } = await changedParts(["first", "second"]);
      let asked = 0;
      // After the first finding settled, other work changes the source of the second.
      const mustYield = async () => {
        if (++asked !== 2) return false;
        const waiting = (await f.providerCalls())[0]!.document!.includes("first")
          ? "second"
          : "first";
        await f.write(`src/${waiting}.ts`, `export const ${waiting} = 3;\n`);
        await f.commit(`change the ${waiting} part again`);
        return false;
      };
      await turn({ mustYield });
      await turn();
      const calls = await f.providerCalls();
      const first = calls[0]!.document;
      const later = calls.filter(
        (call) => call.document !== first && call.task === "document_freshness_candidate",
      );
      expect(await states()).toContain("verified");
      expect(later.length).toBeGreaterThan(0);
      expect(later.at(-1)!.diffs!.some(({ diff }) => diff?.includes("= 3") === true)).toBe(true);
    },
  );

  it("starts no finding that today's token budget cannot pay", { timeout: 240_000 }, async () => {
    const { f, turn, calls } = await changedParts(["first", "second"]);
    const { maximumTokensPerCandidate, maximumTokensPerDay } = documentFreshnessPolicy(
      await loadRepositoryKnowledgePolicy(f.root),
    );
    await startDay(f, maximumTokensPerCandidate + 100, maximumTokensPerDay);
    expect(await turn()).toMatchObject({ result: { admittedCount: 1, candidateCount: 1 } });
    expect(await calls()).toBe(1);
  });

  it("makes no call once the shared one is spent", { timeout: 240_000 }, async () => {
    const { turn, calls } = await reservedTurns();
    expect(await turn({ shared: 0 })).toMatchObject({
      result: { candidateCount: 0, deferred: "knowledge_capacity_unavailable" },
      shared: 0,
    });
    expect(await calls()).toBe(0);
  });

  // Three answers in, the fourth page waits to be asked; six in, the third page to be reviewed.
  it.each([3, 6])(
    "keeps every answer and its tokens when the turn dies after %i calls",
    { timeout: 240_000 },
    async (made) => {
      const { f, turn, states, calls } = await reservedTurns();
      const spent = async () => (await readFreshnessCycleState(f.root)).budget.tokensUsed;
      const dies = async () => {
        if ((await calls()) >= made) throw new Error("the turn died");
        return false;
      };
      await expect(turn({ live: dies })).rejects.toThrow("the turn died");
      expect([await calls(), await spent()]).toEqual([made, made * 9_300]);
      await turn();
      await turn();
      expect([await states(), await calls(), await spent()]).toEqual([["verified"], 8, 8 * 9_300]);
    },
  );

  // A stop before any call spends nothing; one before a later call keeps the answers so far.
  it.each([0, 2, 6])(
    "leaves the finding waiting when the turn is told to stop after %i calls",
    { timeout: 240_000 },
    async (made) => {
      const { f, turn, states, calls } = await reservedTurns();
      const spent = async () => (await readFreshnessCycleState(f.root)).budget.tokensUsed;
      const stop = new AbortController();
      const stops = async () => {
        if ((await calls()) >= made) stop.abort();
        return false;
      };
      expect(await turn({ live: stops, signal: stop.signal })).toMatchObject({
        result: { deferred: "knowledge_capacity_unavailable", verifiedCount: 0 },
      });
      expect(await states()).toEqual(made < 4 ? [] : ["generated"]);
      expect([await calls(), await spent()]).toEqual([made, made * 9_300]);
      await turn();
      await turn();
      expect([await states(), await calls(), await spent()]).toEqual([["verified"], 8, 8 * 9_300]);
    },
  );

  // The third page is being asked, then the second page is being reviewed.
  it.each([2, 5])(
    "leaves the finding waiting when the turn is told to stop inside the call after %i",
    { timeout: 240_000 },
    async (made) => {
      const { f, turn, states, calls, silentProvider } = await reservedTurns();
      const spent = async () => (await readFreshnessCycleState(f.root)).budget.tokensUsed;
      await turn({ calls: made });
      expect([await calls(), await spent()]).toEqual([made, made * 9_300]);
      const silent = await silentProvider();
      const stop = new AbortController();
      const watch = setInterval(() => silent.asked() && stop.abort(), 20);
      const stopped = await turn({ executable: silent.executable, signal: stop.signal });
      clearInterval(watch);
      expect(silent.asked()).toBe(true);
      expect(stopped).toMatchObject({ result: { deferred: "knowledge_capacity_unavailable" } });
      expect(await states()).toEqual(made < 4 ? [] : ["generated"]);
      // The call may have spent tokens, so it is charged at the most it could have.
      const charged = (await spent()) - made * 9_300;
      expect(charged).toBeGreaterThanOrEqual(9_300);
      await turn();
      await turn();
      expect([await states(), await calls()]).toEqual([["verified"], 8]);
      expect(await spent()).toBe(8 * 9_300 + charged);
    },
  );
});
