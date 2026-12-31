// A question over more requests than its document's turns pay is not begun: a smaller one is asked
// in its place, and one that nothing makes smaller says why it waits.
import { rm } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";

import { observeDocumentFreshnessFindings } from "@lervo/repository-knowledge";

import { inspectDocumentFreshnessStatus } from "../src/freshness-status-report.js";
import { freshnessQuestionRequests } from "../src/freshness-turns.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";
import { lines, startDay } from "./freshness-paged-finding.js";
import { testNow } from "./utc-day-clock.js";

vi.setConfig({ testTimeout: 240_000 });

const fixtures: FreshnessFixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const DOCUMENT = "docs/specs/large.md";
const MOST = 6;

/** `document` names `paths`, which then change in one commit; every answer is "no change". */
async function changed(paths: readonly string[], document: string, content: typeof lines) {
  const f = await freshnessFixture(5);
  fixtures.push(f);
  await f.write(DOCUMENT, document);
  for (const value of [1, 2]) {
    for (const [index, path] of paths.entries())
      await f.write(path, `${content(`p${index}_`, value)}\n`);
    await f.commit(`write ${value}`);
  }
  await f.queueSuspicion(DOCUMENT, paths);
  await f.plan({ [DOCUMENT]: { operation: "no_change_needed", hunks: [], inputTokens: 9_000 } });
  return f;
}

/** Each section names the file, so each stands beside every piece of its change. */
const sectionsNaming = (path: string, count: number) =>
  `# Large\n\n${Array.from(
    { length: count },
    (_, index) =>
      `## Part ${index}\n\nSee \`${path}\`. ${"The part does its work. ".repeat(120)}\n`,
  ).join("\n")}`;
const blocksOf =
  (count: number): typeof lines =>
  (prefix, value) =>
    Array.from({ length: count }, (_, block) => lines(`${prefix}${block}_`, value)).join("\n");

const openTargets = async (f: FreshnessFixture) =>
  (
    await observeDocumentFreshnessFindings({ repositoryRoot: f.root, now: new Date(testNow()) })
  ).findings.flatMap(
    ({ documentPath, suspicions = [] }) =>
      suspicions.map(({ target }) => [documentPath, target]) as Array<[string, string]>,
  );
const generationPages = async (f: FreshnessFixture) =>
  (await f.providerCalls()).filter((call) => call.task === "document_freshness_candidate");

describe("the requests of one question", () => {
  it("are what its document's turns pay while others wait: two days', or a week's for one reason", () => {
    const of = (maximumTokensPerDay: number, reasons: number) =>
      freshnessQuestionRequests(
        { maximumTokensPerCandidate: 30_000, maximumTokensPerDay },
        reasons,
      );
    expect(of(150_000, 2)).toBe(MOST);
    expect([of(150_000, 1), of(150_000, 0)]).toEqual([21, 21]);
    expect(of(240_000, 2)).toBe(12);
    // A day that leaves the others nothing still pays a document one request.
    expect([of(60_000, 2), of(30_000, 2)]).toEqual([2, 2]);
  });

  it("stay within the bound for a document with many changes, and every change is asked", async () => {
    const paths = Array.from({ length: 8 }, (_, index) => `src/part${index}.ts`);
    const f = await changed(paths, "# Large\n\nThe parts change together.\n", lines);
    const asked = new Set<string>();
    for (let day = 0; day < 4 && (await openTargets(f)).length > 0; day += 1) {
      await startDay(f);
      for (let cycle = 0; cycle < 2; cycle += 1) await f.cycle();
    }
    for (const call of await generationPages(f)) {
      expect(call.page?.count ?? 1).toBeLessThanOrEqual(MOST);
      for (const path of call.paths ?? []) asked.add(path);
    }
    expect([...asked].sort()).toEqual(paths);
    expect(await openTargets(f)).toEqual([]);
  });

  it("may be more for one change that nothing makes smaller, asked over several days", async () => {
    const path = "src/part.ts";
    const f = await changed([path], sectionsNaming(path, 5), blocksOf(2));
    for (let day = 0; day < 7 && (await openTargets(f)).length > 0; day += 1) {
      await startDay(f);
      for (let cycle = 0; cycle < 2; cycle += 1) await f.cycle();
    }
    const pages = (await generationPages(f)).map((call) => call.page);
    expect(pages.length).toBeGreaterThan(MOST);
    expect(pages).toEqual(pages.map((_, index) => ({ number: index + 1, count: pages.length })));
    expect(await openTargets(f)).toEqual([]);
  });

  it("are not begun when one change alone takes too many, and the reason stays in the status", async () => {
    const path = "src/part.ts";
    const f = await changed([path], sectionsNaming(path, 8), blocksOf(6));
    // Another document that waits is asked in the same cycle.
    await f.write("docs/specs/small.md", "# Small\n\nSee `src/part-of-small.ts`.\n");
    await f.write("src/part-of-small.ts", `${lines("s", 1)}\n`);
    await f.commit("add the small one");
    await f.write("src/part-of-small.ts", `${lines("s", 2)}\n`);
    await f.commit("change the small one");
    await f.queueSuspicion("docs/specs/small.md", "src/part-of-small.ts");
    await f.plan({
      "docs/specs/small.md": { operation: "no_change_needed", hunks: [], inputTokens: 9_000 },
    });
    for (let cycle = 0; cycle < 4; cycle += 1) await f.cycle();
    expect((await generationPages(f)).map((call) => call.paths)).toEqual([
      ["src/part-of-small.ts"],
    ]);
    expect(await openTargets(f)).toEqual([[DOCUMENT, `path:${path}`]]);
    const { technicalRecovery } = await inspectDocumentFreshnessStatus(f.root, new Date(testNow()));
    expect(technicalRecovery).toMatchObject({
      exhausted: 1,
      reasonCounts: { freshness_question_over_turns: 1 },
    });
  });
});
