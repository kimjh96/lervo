import { existsSync } from "node:fs";
import { chmod, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  FRESHNESS_PREPARATION_CALLS_PER_TURN,
  prepareDocumentFreshness,
} from "../src/freshness-preparation.js";
import { listFreshnessCandidates, readFreshnessCycleState } from "../src/freshness-state-store.js";
import { reserveFreshnessPreparation } from "../src/maintenance-schedule.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";
import { pagedFinding } from "./freshness-paged-finding.js";
import { testNow } from "./utc-day-clock.js";

// The fixture repository stands in for the store's view; the route is tested with the store.
vi.mock("../src/knowledge-write-route.js", async (original) => ({
  ...(await original<typeof import("../src/knowledge-write-route.js")>()),
  readKnowledgeOwnerWriteRoute: async () => ({ route: "view" }),
}));

const fixtures: FreshnessFixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/** A finding of four pages, and the resident's reserved turns over it. */
async function reservedTurns(maximumTokensPerDay = 150_000) {
  const { f } = await pagedFinding(maximumTokensPerDay, (fixture) => void fixtures.push(fixture));
  return turnsOver(f);
}

/** Two documents that each name a file that moved: two findings, each settled by an edit. */
async function twoEdits() {
  const f = await freshnessFixture(5);
  fixtures.push(f);
  const names = ["first", "second"];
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
  await f.plan(
    Object.fromEntries(
      names.map((name) => [
        `docs/specs/${name}.md`,
        {
          operation: "edit" as const,
          hunks: [
            {
              before: `Read \`docs/old/${name}.md\`.`,
              after: `Read \`docs/${name}.md\`.`,
              evidencePaths: [`docs/${name}.md`],
            },
          ],
        },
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
        live?: () => Promise<boolean>;
        signal?: AbortSignal;
        executable?: string;
      } = {},
    ) {
      // Two turns of the schedule pass, so this one is reserved for preparation.
      await reserveFreshnessPreparation(f.root);
      await reserveFreshnessPreparation(f.root);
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
        },
        options.calls ?? FRESHNESS_PREPARATION_CALLS_PER_TURN,
        options.mustYield ?? (async () => false),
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

  it("admits one finding, though calls are left for the next", { timeout: 240_000 }, async () => {
    const { f, turn } = await twoEdits();
    const asked = async () => new Set((await f.providerCalls()).map((call) => call.document)).size;
    expect(await turn()).toMatchObject({
      result: { findingCount: 2, admittedCount: 1, candidateCount: 1, reviewDue: false },
      shared: 0,
    });
    expect(await asked()).toBe(1);
    await turn();
    expect(await asked()).toBe(2);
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
