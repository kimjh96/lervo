// ADR-1125: two changes wait for one document, and the evidence of the older cannot be gathered. The
// newer one is asked all the same, and the older stays open and visible.
import { rm } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  observeDocumentFreshnessFindings,
  type DocumentFreshnessCrossCheckInputV1,
} from "@lervo/repository-knowledge";

import { listFreshnessCandidates } from "../src/freshness-state-store.js";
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
      "bytes that are no text",
      "src/data.bin",
      (value: number) => ({ "src/data.bin": `\0\0${value}` }),
      { changed_path_without_evidence: 1 },
    ],
  ])("asks the newer change past an older one with %s", async (_, old, files, gapCounts) => {
    const f = await changedTwice(old, files);
    const target = `path:${old.replace(/\/$/u, "")}`;
    expect(await openTargets(f)).toEqual([[target, `path:${NEW}`].sort()]);
    // The smaller question takes the place of the joined one in the same cycle (ADR-1134).
    await f.cycle();
    expect((await f.providerCalls()).map((call) => call.paths)).toEqual([[NEW]]);
    await f.cycle();
    const calls = await f.providerCalls();
    expect(calls.map((call) => [call.task, call.paths])).toEqual([
      ["document_freshness_candidate", [NEW]],
      ["document_freshness_assessment_review", [NEW]],
    ]);
    // The answered one is closed; the other stays open, and is given up without a call.
    expect(await openTargets(f)).toEqual([[target]]);
    for (let cycle = 0; cycle < 4; cycle += 1) await f.cycle();
    expect(await f.providerCalls()).toHaveLength(calls.length);
    expect(await openTargets(f)).toEqual([[target]]);
    expect(await recovery(f)).toMatchObject({ pending: 0, exhausted: 1, narrowed: 0, gapCounts });
    expect(await f.cycle()).toMatchObject({ status: "unchanged" });
  });

  it("asks a document that gets a new suspicion each cycle about each of them", async () => {
    const f = await freshnessFixture(5);
    fixtures.push(f);
    const newcomers = ["src/n0.ts", "src/n1.ts", "src/n2.ts", "src/n3.ts"];
    const all = ["src/data.bin", ...newcomers];
    const change = async (path: string, value: number) => {
      await f.write(path, path.endsWith(".bin") ? `\0\0${value}` : source(value));
      await f.commit(`${value} in ${path}`);
    };
    await f.write(DOCUMENT, `# One\n\n${all.map((path) => `See \`${path}\`.`).join("\n")}\n`);
    for (const path of all) await change(path, 1);
    await f.plan({ [DOCUMENT]: { operation: "no_change_needed" } });
    await change("src/data.bin", 2);
    await f.queueSuspicion(DOCUMENT, "src/data.bin", null, 3);
    const callsAfterEach: number[] = [];
    for (const [index, path] of newcomers.entries()) {
      await change(path, 2);
      await new Promise((passed) => setTimeout(passed, 5));
      await f.queueSuspicion(DOCUMENT, path, null, 4 + index);
      await f.cycle();
      callsAfterEach.push((await f.providerCalls()).length);
    }
    for (const [index, calls] of callsAfterEach.entries())
      expect(calls).toBeGreaterThan(callsAfterEach[index - 1] ?? 0);
    for (let cycle = 0; cycle < 4; cycle += 1) await f.cycle();
    expect(await openTargets(f)).toEqual([["path:src/data.bin"]]);
  });

  it("asks the other reasons of one suspicion past the one that cannot be asked", async () => {
    const f = await freshnessFixture(5);
    fixtures.push(f);
    const targets = ["src/a.ts", "src/data.bin", "src/b.ts"];
    const write = async (value: number, message: string) => {
      for (const path of targets)
        await f.write(path, path.endsWith(".bin") ? `\0\0${value}` : source(value));
      await f.commit(message);
    };
    await f.write(DOCUMENT, `# One\n\n${targets.map((path) => `See \`${path}\`.`).join("\n")}\n`);
    await write(1, "add the parts");
    await write(2, "change the parts");
    await f.queueSuspicion(DOCUMENT, targets, null, 3);
    await f.plan({ [DOCUMENT]: { operation: "no_change_needed" } });
    await f.cycle();
    await f.cycle();
    const calls = await f.providerCalls();
    expect(calls[0]!.paths).toEqual(["src/a.ts", "src/b.ts"]);
    // What was answered is not asked again; the rest stays open.
    expect(await openTargets(f)).toEqual([["path:src/data.bin"]]);
    for (let cycle = 0; cycle < 3; cycle += 1) await f.cycle();
    expect(await f.providerCalls()).toHaveLength(calls.length);
  });
});

/** ADR-1134: a folder no question carries whole is told by the list of its changes. */
describe("a changed folder with more than one question carries", () => {
  const kept = async (f: FreshnessFixture) =>
    (await inspectDocumentFreshnessStatus(f.root, new Date(testNow()))).listedFolderAnswers;

  it("is asked by its list, with its nearest changes whole", async () => {
    const f = await changedTwice("src/old/", (value) => folder(300, value));
    await f.cycle();
    await f.cycle();
    const calls = await f.providerCalls();
    expect(calls.map((call) => call.task)).toEqual([
      "document_freshness_candidate",
      "document_freshness_assessment_review",
    ]);
    expect(calls[0]!.paths).toContain(NEW);
    expect(calls[0]!.paths!.length).toBeLessThan(20);
    expect(calls[0]!.systemPrompt).toContain("with a listing");
    expect(await openTargets(f)).toEqual([]);
    expect(await kept(f)).toBe(1);
    await f.cycle();
    expect(await f.cycle()).toMatchObject({ status: "unchanged" });
    expect(await f.providerCalls()).toHaveLength(calls.length);
  });

  it("gives the reviewer of a correction the moves that its writer saw", async () => {
    const f = await freshnessFixture(5);
    fixtures.push(f);
    const parts = async (value: number) => {
      for (const [path, content] of Object.entries(folder(300, value, "bulk")))
        await f.write(path, content);
    };
    const text = (name: string, lines: number) =>
      Array.from({ length: lines }, (_, at) => `export const v${at} = "${name}";\n`).join("");
    const stale = "The history reader, `history-reader.ts`, is in the core folder.";
    await parts(1);
    await f.write("src/core/history-reader.ts", text("history", 30));
    await f.write("src/core/wait-clock.ts", text("wait", 30));
    await f.write(DOCUMENT, `# One\n\nSee \`src/\`.\n\n${stale}\n\nThe wait clock waits.\n`);
    await f.commit("before");
    await parts(2);
    await f.git(["mv", "src/core/history-reader.ts", "src/bulk/history-reader.ts"]);
    await f.write("src/core/wait-clock.ts", text("clock", 900));
    await f.commit("after");
    await f.queueSuspicion(DOCUMENT, "src");
    const after = stale.replace("core", "bulk");
    await f.plan({
      [DOCUMENT]: {
        operation: "edit",
        hunks: [{ before: stale, after, evidencePaths: ["src"] }],
      },
    });
    await f.cycle();
    const [candidate] = await listFreshnessCandidates(f.root);
    const hash = candidate!.crossCheckReview!.inputHash!.replace("sha256:", "");
    const stored = await f.storage.artifacts.get(`lervo-cas://sha256/${hash}`);
    const { evidence } = JSON.parse(
      new TextDecoder().decode(stored),
    ) as DocumentFreshnessCrossCheckInputV1;
    expect(evidence.map(({ path, truncated }) => [path, truncated])).toEqual([["src", false]]);
    const lines = evidence[0]!.excerpt.split("\n");
    expect(lines).toContain("src/core/history-reader.ts → src/bulk/history-reader.ts");
    expect(lines.slice(-2)).toEqual([
      "changed, but the change is not read (1 files):",
      "src/core/wait-clock.ts",
    ]);
  });

  it("is listed when the files of two folders are too many to bind together", async () => {
    const f = await changedTwice(
      "src/old/",
      (value) => folder(250, value),
      "src/new/",
      (value) => folder(10, value, "new"),
    );
    await f.cycle();
    await f.cycle();
    expect((await f.providerCalls()).map((call) => call.task)).toEqual([
      "document_freshness_candidate",
      "document_freshness_assessment_review",
    ]);
    expect(await openTargets(f)).toEqual([]);
    expect(await kept(f)).toBe(1);
  });

  it("is listed when one of its files is no text, with the others whole", async () => {
    const f = await changedTwice("src/old/", (value) => ({
      "src/old/a.ts": source(value),
      "src/old/b.png": `\0\0${value}`,
    }));
    await f.cycle();
    const [call] = await f.providerCalls();
    expect(call!.paths).toEqual(expect.arrayContaining([NEW, "src/old/a.ts"]));
    expect(call!.paths).not.toContain("src/old/b.png");
    expect(call!.systemPrompt).toContain("with a listing");
    await f.cycle();
    expect(await openTargets(f)).toEqual([]);
    expect(await kept(f)).toBe(1);
  });

  it("is told whole while one question carries it", async () => {
    const f = await changedTwice("src/old/", (value) => folder(20, value));
    await f.cycle();
    const [call] = await f.providerCalls();
    expect(call!.paths).toHaveLength(21);
    expect(call!.systemPrompt).not.toContain("with a listing");
    expect(await kept(f)).toBe(0);
  });
});
