import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect } from "vitest";

import { freshnessBudgetDay } from "../src/freshness-cross-check-budget.js";
import { readFreshnessCycleState, writeFreshnessCycleState } from "../src/freshness-state-store.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";
import { testNow } from "./utc-day-clock.js";

const pagedPaths = ["src/p0.ts", "src/p1.ts", "src/p2.ts", "src/p3.ts"];
export const lines = (prefix: string, value: number) =>
  Array.from({ length: 150 }, (_, index) => `export const ${prefix}${index} = ${value};`).join(
    "\n",
  );

export const TOKENS_PER_DAY = 150_000;

/** A later day: the observation is read again, and other documents spent all but `left` of it. */
export async function startDay(
  f: FreshnessFixture,
  left = TOKENS_PER_DAY,
  perDay = TOKENS_PER_DAY,
) {
  const state = await readFreshnessCycleState(f.root);
  const day = freshnessBudgetDay(new Date(testNow()));
  await writeFreshnessCycleState(f.root, {
    ...state,
    observationKey: null,
    budget: { ...state.budget, day, tokensUsed: perDay - left, attempts: 0, verified: 0 },
  });
}

/**
 * Four changed paths of 150 lines each make a finding of four pages at 9,300 tokens a call. Every
 * day leaves it `left` tokens.
 */
export async function pagedFinding(left: number, opened: (fixture: FreshnessFixture) => void) {
  const f = await freshnessFixture(5);
  opened(f);
  const policyPath = resolve(f.root, ".lervo/knowledge/policy.yaml");
  const policy = JSON.parse(await readFile(policyPath, "utf8")) as Record<string, unknown>;
  await writeFile(
    policyPath,
    JSON.stringify({
      ...policy,
      documentFreshness: {
        maximumTokensPerCandidate: 30_000,
        maximumTokensPerDay: TOKENS_PER_DAY,
      },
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
  await startDay(f, left);
  let at = testNow();
  return {
    f,
    firstDay: () => f.cycle(new Date(at)),
    // A resident's next turn: the same day, with one provider call to make.
    turn: () => f.cycle(new Date((at += 60_000)), "apply", 1),
    nextDay: async () => {
      await startDay(f, left);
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
