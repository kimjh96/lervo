// A question over more requests than its document's turns pay is not begun: a smaller one is asked
// in its place, and one that nothing makes smaller says why it waits.
import { rm } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  observeDocumentFreshnessFindings,
  updateDocumentFreshnessSuspicionSets,
} from "@lervo/repository-knowledge";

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
/** The files of a folder that change together: each is small enough to go whole (ADR-1218). */
const filesOf = (folder: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${folder}/part${String(index + 10)}.ts`);

/** The reasons of the document's one suspicion, in place of those of `changed`. */
const setReasons = async (
  f: FreshnessFixture,
  targets: Array<[path: string, line: number]>,
  amendments: readonly string[] = [],
) =>
  updateDocumentFreshnessSuspicionSets(f.root, new Date(testNow()), (sets) =>
    sets.map((set) => ({
      ...set,
      documents: set.documents.map((document) => ({
        ...document,
        reasons: [
          ...targets.map(([path, line]) => ({
            ...{ reason: "path_changed" as const, target: `path:${path}`, line, via: null },
          })),
          ...amendments.map((via) => ({
            ...{ reason: "target_amended" as const, target: "path:docs/adr/zero.md", line: 5, via },
          })),
        ],
      })),
    })),
  );

/**
 * Days of two cycles until at most `stay` changes are open, `most` of them at the most; other
 * documents leave each day `left` tokens.
 */
async function days(f: FreshnessFixture, most: number, left?: number, stay = 0) {
  for (let day = 0; day < most && (await openTargets(f)).length > stay; day += 1) {
    await startDay(f, left);
    for (let cycle = 0; cycle < 2; cycle += 1) await f.cycle();
  }
}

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
  it("are what its document's turns pay while others wait: two days', or a week's for one part", () => {
    const of = (maximumTokensPerDay: number, parts: number) =>
      freshnessQuestionRequests({ maximumTokensPerCandidate: 30_000, maximumTokensPerDay }, parts);
    expect(of(150_000, 2)).toBe(MOST);
    expect(of(150_000, 1)).toBe(21);
    expect(of(240_000, 2)).toBe(12);
    // A day that leaves the others nothing still pays a document one request.
    expect([of(60_000, 2), of(30_000, 2)]).toEqual([2, 2]);
  });

  it("stay within the bound for a document with many changes, and every change is asked", async () => {
    const paths = Array.from({ length: 8 }, (_, index) => `src/part${index}.ts`);
    const f = await changed(paths, "# Large\n\nThe parts change together.\n", lines);
    const asked = new Set<string>();
    await days(f, 4);
    for (const call of await generationPages(f)) {
      expect(call.page?.count ?? 1).toBeLessThanOrEqual(MOST);
      for (const path of call.paths ?? []) asked.add(path);
    }
    expect([...asked].sort()).toEqual(paths);
    expect(await openTargets(f)).toEqual([]);
  });

  it("may be more for one change that nothing makes smaller, asked over several days", async () => {
    const path = "src/kit";
    const f = await changed(filesOf(path, 4), sectionsNaming(path, 5), lines);
    // Each of the five lines that name the folder is a reason, and none of them makes it smaller.
    await setReasons(
      f,
      Array.from({ length: 5 }, (_, index) => [path, 5 + index * 4]),
    );
    await days(f, 7);
    const pages = (await generationPages(f)).map((call) => call.page);
    expect(pages.length).toBeGreaterThan(MOST);
    expect(pages).toEqual(pages.map((_, index) => ({ number: index + 1, count: pages.length })));
    expect(await openTargets(f)).toEqual([]);
  });

  it("are each asked once when a smaller question takes several days", async () => {
    const folder = "src/kit";
    const files = filesOf(folder, 3);
    const f = await changed(files, sectionsNaming(folder, 5), lines);
    await setReasons(f, [
      [folder, 5],
      [files[0]!, 9],
    ]);
    await days(f, 10, 60_000);
    expect(await openTargets(f)).toEqual([]);
    // The folder alone took the place of both in the first cycle, whose answers are kept.
    const pages = (await generationPages(f)).map((call) => call.page!);
    const { count } = pages[0]!;
    expect(count).toBeGreaterThan(MOST);
    expect(pages.slice(0, count).map(({ number }) => number)).toEqual(
      Array.from({ length: count }, (_, index) => index + 1),
    );
  });

  it("leave out the amendments that only inform when they make the question too large", async () => {
    const path = "src/kit";
    const f = await changed(filesOf(path, 4), sectionsNaming(path, 5), lines);
    const informing = ["docs/adr/one.md", "docs/adr/two.md"];
    for (const via of informing) await f.write(via, `# Amends\n\n${"It says so. ".repeat(900)}\n`);
    await f.commit("amend");
    await setReasons(f, [[path, 5]], informing);
    await days(f, 7);
    expect(await openTargets(f)).toEqual([]);
    const { technicalRecovery } = await inspectDocumentFreshnessStatus(f.root, new Date(testNow()));
    expect(technicalRecovery).toMatchObject({ exhausted: 0 });
  });

  it("hold back no other change, however many cannot be asked", async () => {
    // Bytes that are no text, for a third of the changes, newest and oldest among them.
    const paths = Array.from({ length: 18 }, (_, index) => `src/${String(index + 10)}.ts`);
    const unreadable = paths.filter((_, index) => index % 3 === 0);
    const f = await changed(paths, "# Large\n\nThe parts change together.\n", (prefix, value) =>
      unreadable.some((path) => prefix === `p${paths.indexOf(path)}_`)
        ? `\0\0${value}`
        : `export const ${prefix} = ${value};`,
    );
    // A slow machine gets less far in the time one cycle looks for a smaller question.
    await days(f, 8, undefined, unreadable.length);
    expect(await openTargets(f)).toEqual(unreadable.map((path) => [DOCUMENT, `path:${path}`]));
    // Now they are the whole question. Once its evidence was read, the status says nothing asks it.
    for (let cycle = 0; cycle < 4; cycle += 1) await f.cycle();
    const { technicalRecovery } = await inspectDocumentFreshnessStatus(f.root, new Date(testNow()));
    expect(technicalRecovery).toMatchObject({ pending: 0, exhausted: 1 });
  });

  it("are not begun when one change alone takes too many, and the reason stays in the status", async () => {
    const path = "src/kit";
    const f = await changed(filesOf(path, 6), sectionsNaming(path, 8), lines);
    await setReasons(f, [[path, 5]]);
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
