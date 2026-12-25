import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  listFreshnessCandidates,
  readFreshnessCycleState,
  writeFreshnessCycleState,
} from "../src/freshness-state-store.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";
import { testNow } from "./utc-day-clock.js";

const fixtures: FreshnessFixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const pagedPaths = ["src/p0.ts", "src/p1.ts", "src/p2.ts", "src/p3.ts"];
const lines = (prefix: string, value: number) =>
  Array.from({ length: 150 }, (_, index) => `export const ${prefix}${index} = ${value};`).join(
    "\n",
  );

/** Four changed paths of 150 lines each make a finding of four pages at 9,300 tokens a call. */
async function pagedFinding(maximumTokensPerDay: number) {
  const f = await freshnessFixture(5);
  fixtures.push(f);
  const policyPath = resolve(f.root, ".lervo/knowledge/policy.yaml");
  const policy = JSON.parse(await readFile(policyPath, "utf8")) as Record<string, unknown>;
  await writeFile(
    policyPath,
    JSON.stringify({
      ...policy,
      documentFreshness: { maximumTokensPerCandidate: 30_000, maximumTokensPerDay },
    }),
  );
  await f.plan({
    "docs/specs/paged.md": { operation: "no_change_needed", hunks: [], inputTokens: 9_000 },
  });
  await f.write("docs/specs/linked.md", "# Linked\n\nOld words.\n");
  await f.write(
    "docs/specs/paged.md",
    "# Paged\n\nThe parts change together, as [the linked document](linked.md) says.\n",
  );
  for (const [index, path] of pagedPaths.entries())
    await f.write(path, `${lines(`p${index}_`, 1)}\n`);
  await f.commit("add the parts", "2023-01-02T00:00:00Z");
  for (const [index, path] of pagedPaths.entries())
    await f.write(path, `${lines(`p${index}_`, 2)}\n`);
  await f.commit("change the parts");
  await f.queueSuspicion("docs/specs/paged.md", pagedPaths, null, 0);
  let at = testNow();
  return {
    f,
    firstDay: () => f.cycle(new Date(at)),
    // A resident's next turn: the same day, with one provider call to make.
    turn: () => f.cycle(new Date((at += 60_000)), "apply", 1),
    // A later day: the observation is read again and the day's budget is spent from zero.
    nextDay: async () => {
      const state = await readFreshnessCycleState(f.root);
      await writeFreshnessCycleState(f.root, {
        ...state,
        observationKey: null,
        budget: { ...state.budget, tokensUsed: 0, attempts: 0, verified: 0 },
      });
      await f.cycle(new Date((at += 60_000)));
    },
    pages: async () =>
      (await f.providerCalls())
        .filter((call) => call.task === "document_freshness_candidate")
        .map((call) => call.page),
    carried: async () => {
      const entries = Object.entries((await readFreshnessCycleState(f.root)).pageAnswers ?? {});
      expect(entries.length).toBeLessThanOrEqual(1);
      return entries[0];
    },
  };
}

describe("ADR-0791 carried page answers", () => {
  it(
    "drops a finding's carried answers when its bundle changed under the same digest",
    { timeout: 180_000 },
    async () => {
      const { f, firstDay, nextDay, pages, carried } = await pagedFinding(45_000);
      await firstDay();
      expect(await pages()).toEqual([1, 2].map((number) => ({ number, count: 4 })));
      const [digest, first] = (await carried())!;
      expect(first).toMatchObject({ tokensObserved: 2 * 9_300 });

      // A commit no suspicion records, as in a repository whose user-owned git hook keeps human
      // commits unrecorded, changes page 1's path again. The finding keeps its digest, pinned to
      // the suspicion's head, and its bundle's diff, read at HEAD, now holds the new bytes.
      await f.write("src/p0.ts", `${lines("p0_", 3)}\n`);
      await f.commit("change p0 again");
      await nextDay();

      // The old bundle's answers never judge the new one: day two asks from page 1 again.
      expect(await pages()).toEqual([1, 2, 1, 2].map((number) => ({ number, count: 4 })));
      expect(await listFreshnessCandidates(f.root)).toEqual([]);
      const [key, second] = (await carried())!;
      expect(key).toBe(digest);
      expect(second.bundleHash).not.toBe(first.bundleHash);
      // The new bundle's entry holds only its own two answers and the tokens spent on it.
      expect(second.answers).toHaveLength(2);
      expect(second.tokensObserved).toBe(2 * 9_300);
    },
  );

  it(
    "charges every earlier day's pages when a finding is carried more than once",
    { timeout: 240_000 },
    async () => {
      // A day of 35,000 pays one page of 9,300 before the next page's 30,000 is over what is left.
      const { f, firstDay, nextDay, pages, carried } = await pagedFinding(35_000);
      const days: number[] = [];
      await firstDay();
      for (let day = 0; day < 3; day += 1) {
        days.push((await carried())![1].tokensObserved);
        await nextDay();
      }
      expect(days).toEqual([9_300, 2 * 9_300, 3 * 9_300]);
      expect(await pages()).toEqual([1, 2, 3, 4].map((number) => ({ number, count: 4 })));
      expect(await carried()).toBeUndefined();
      const [candidate] = await listFreshnessCandidates(f.root);
      expect(candidate).toMatchObject({
        state: "generated",
        requestPages: 4,
        tokensObserved: 4 * 9_300,
      });
    },
  );

  it(
    "finishes a finding of four pages in four cycles that may each make one call",
    { timeout: 240_000 },
    async () => {
      const { f, turn, pages, carried } = await pagedFinding(150_000);
      const spent: number[] = [];
      for (let cycle = 0; cycle < 3; cycle += 1) {
        expect(await turn()).toMatchObject({
          candidateCount: 0,
          deferred: "knowledge_capacity_unavailable",
        });
        spent.push((await carried())![1].tokensObserved);
      }
      expect(spent).toEqual([9_300, 2 * 9_300, 3 * 9_300]);
      expect(await turn()).toMatchObject({ candidateCount: 1, deferred: null });
      expect(await pages()).toEqual([1, 2, 3, 4].map((number) => ({ number, count: 4 })));
      expect(await carried()).toBeUndefined();
      expect((await readFreshnessCycleState(f.root)).budget.tokensUsed).toBe(4 * 9_300);
      const [candidate] = await listFreshnessCandidates(f.root);
      expect(candidate).toMatchObject({
        state: "generated",
        requestPages: 4,
        tokensObserved: 4 * 9_300,
      });

      // Its review asks one page a cycle as well, and settles with the fourth.
      const reviewed: string[] = [];
      for (let cycle = 0; cycle < 4; cycle += 1) {
        await turn();
        reviewed.push((await listFreshnessCandidates(f.root))[0]!.state);
      }
      expect(reviewed).toEqual(["generated", "generated", "generated", "verified"]);
      const calls = await f.providerCalls();
      expect(calls).toHaveLength(8);
      expect((await readFreshnessCycleState(f.root)).budget.tokensUsed).toBe(8 * 9_300);
    },
  );

  it(
    "keeps the answers when only a file the document links moved",
    { timeout: 240_000 },
    async () => {
      const { f, turn, pages, carried } = await pagedFinding(150_000);
      await turn();
      const [digest, first] = (await carried())!;

      // The witness binds the linked file's object, and no page carries that file.
      await f.write("docs/specs/linked.md", "# Linked\n\nNew words.\n");
      await f.commit("change the linked document");
      await turn();

      expect(await pages()).toEqual([1, 2].map((number) => ({ number, count: 4 })));
      const [key, second] = (await carried())!;
      expect(key).toBe(digest);
      expect(second.bundleHash).toBe(first.bundleHash);
      expect(second.answers).toHaveLength(2);

      await turn();
      await turn();
      const linked = (await f.git(["rev-parse", "HEAD:docs/specs/linked.md"])).trim();
      const [candidate] = await listFreshnessCandidates(f.root);
      expect(candidate).toMatchObject({ state: "generated", requestPages: 4 });
      // The candidate stands on the witness of the bytes at the end, not of the first page's cycle.
      expect(candidate!.dependencyWitness!.objects).toContainEqual({
        path: "docs/specs/linked.md",
        objectName: linked,
      });
    },
  );
});
