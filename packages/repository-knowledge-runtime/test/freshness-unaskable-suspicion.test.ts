// ADR-1125: two changes wait for one document, and the evidence of the older cannot be gathered. The
// newer one is asked all the same, and the older stays open and visible.
import { rm } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";

import { observeDocumentFreshnessFindings } from "@lervo/repository-knowledge";

import { inspectDocumentFreshnessStatus } from "../src/freshness-status-report.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";
import { testNow } from "./utc-day-clock.js";

vi.setConfig({ testTimeout: 120_000 });

const fixtures: FreshnessFixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const DOCUMENT = "docs/specs/one.md";
const NEW = "src/new.ts";
const source = (value: number) => `export const limit = ${value};\n`;
const folder = (count: number, value: number, name = "old") =>
  Object.fromEntries(
    Array.from({ length: count }, (_, at) => [`src/${name}/f${at}.ts`, source(value)] as const),
  );

/** A document that names `old` and `recent`, both of which then change, one after the other. */
async function changedTwice(
  old: string,
  files: (value: number) => Record<string, string>,
  recent = NEW,
  newer: typeof files = (value) => ({ [NEW]: source(value) }),
) {
  const f = await freshnessFixture(5);
  fixtures.push(f);
  const write = async (written: Record<string, string>, message: string) => {
    for (const [path, content] of Object.entries(written)) await f.write(path, content);
    // The fixture ignores some of these names, which a repository can still hold.
    await f.git(["add", "-f", ...Object.keys(written)]);
    await f.commit(message);
  };
  await write(
    {
      ...{ ...files(1), ...newer(1) },
      [DOCUMENT]: `# One\n\nSee \`${old}\`.\n\nAlso \`${recent}\`.\n`,
    },
    "add the document",
  );
  await write(files(2), "change the old one");
  await f.queueSuspicion(DOCUMENT, old.replace(/\/$/u, ""));
  await new Promise((passed) => setTimeout(passed, 5));
  await write(newer(2), "change the new one");
  await f.queueSuspicion(DOCUMENT, recent.replace(/\/$/u, ""), null, 5);
  await f.plan({ [DOCUMENT]: { operation: "no_change_needed" } });
  return f;
}

const openTargets = async (f: FreshnessFixture) =>
  (
    await observeDocumentFreshnessFindings({ repositoryRoot: f.root, now: new Date(testNow()) })
  ).findings.map((finding) => finding.suspicions?.map(({ target }) => target));
const recovery = async (f: FreshnessFixture) =>
  (await inspectDocumentFreshnessStatus(f.root, new Date(testNow()))).technicalRecovery;

describe("a joined question whose evidence cannot be gathered", () => {
  it.each([
    [
      "a name that may hold a secret",
      "src/api-token.ts",
      (value: number) => ({ "src/api-token.ts": source(value) }),
      { changed_path_not_readable: 1 },
    ],
    [
      "a name that is not read",
      "logs/run.ts",
      (value: number) => ({ "logs/run.ts": source(value) }),
      { changed_path_not_readable: 1 },
    ],
    [
      "more files than one question binds",
      "src/old/",
      (value: number) => folder(300, value),
      { too_many_changed_paths: 1 },
    ],
    // No gap tells the path here: the evidence only says that it is not whole.
    [
      "bytes that are no text",
      "src/data.bin",
      (value: number) => ({ "src/data.bin": `\0\0${value}` }),
      {},
    ],
  ])("asks the newer change past an older one with %s", async (_, old, files, gapCounts) => {
    const f = await changedTwice(old, files);
    const target = `path:${old.replace(/\/$/u, "")}`;
    expect(await openTargets(f)).toEqual([[target, `path:${NEW}`].sort()]);
    await f.cycle();
    expect(await f.providerCalls()).toEqual([]);
    await f.cycle();
    expect(await recovery(f)).toMatchObject({ exhausted: 0, narrowed: 1, gapCounts });
    await f.cycle();
    const calls = await f.providerCalls();
    expect(calls.map((call) => call.task)).toEqual([
      "document_freshness_candidate",
      "document_freshness_assessment_review",
    ]);
    // The answered one is closed; the other stays open, and is given up without a call.
    expect(await openTargets(f)).toEqual([[target]]);
    for (let cycle = 0; cycle < 4; cycle += 1) await f.cycle();
    expect(await f.providerCalls()).toHaveLength(calls.length);
    expect(await openTargets(f)).toEqual([[target]]);
    expect(await recovery(f)).toMatchObject({ pending: 0, exhausted: 1, narrowed: 0 });
    expect(await f.cycle()).toMatchObject({ status: "unchanged" });
  });

  it("asks the newer folder when the files of two fit no question together", async () => {
    const f = await changedTwice(
      "src/old/",
      (value) => folder(250, value),
      "src/new/",
      (value) => folder(10, value, "new"),
    );
    for (let cycle = 0; cycle < 3; cycle += 1) await f.cycle();
    expect((await f.providerCalls()).map((call) => call.task)).toEqual([
      "document_freshness_candidate",
      "document_freshness_assessment_review",
    ]);
    expect(await openTargets(f)).toEqual([["path:src/old"]]);
  });
});
