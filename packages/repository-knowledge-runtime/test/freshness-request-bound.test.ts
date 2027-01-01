import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type {
  DocumentFreshnessCandidateV1,
  DocumentFreshnessFindingV1,
} from "@lervo/repository-knowledge";

import { freshnessNamedLines } from "../src/freshness-document-anchors.js";
import { freshnessDocumentWindow } from "../src/freshness-document-window.js";
import { freshnessAssessmentReviewPrompt } from "../src/freshness-assessment-review.js";
import type { FreshnessEvidenceBundleV1 } from "../src/freshness-evidence-bundle.js";
import { freshnessGenerationRequestBytes } from "../src/freshness-generation.js";
import { freshnessRequestBytesBound } from "../src/freshness-request-bound.js";
import {
  freshnessPagedExplanation,
  freshnessRequestPages,
  freshnessReviewDue,
} from "../src/freshness-request-pages.js";
import {
  listFreshnessCandidates,
  readFreshnessCycleState,
  writeFreshnessCycleState,
} from "../src/freshness-state-store.js";
import { FRESHNESS_WHOLE_CHANGE_REQUESTS } from "../src/freshness-turns.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";
import { startDay, TOKENS_PER_DAY } from "./freshness-paged-finding.js";
import { minutesAhead, testNow } from "./utc-day-clock.js";

const fixtures: FreshnessFixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const filler = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    [
      `## Section ${index}`,
      "",
      `Paragraph ${index} explains a part of the system in plain words that never change here.`,
      "It keeps going for a while so that the whole document is far larger than its window.",
      "",
    ].join("\n"),
  ).join("\n");

describe("freshness document window", () => {
  it("carries a document within the bound, or one whose finding names no line, whole", () => {
    expect(
      freshnessDocumentWindow({ text: "# T\n\nbody\n", lines: [3], maximumBytes: 100 }),
    ).toEqual({ text: "# T\n\nbody\n" });
    const large = `# T\n\n${filler(20)}`;
    expect(freshnessDocumentWindow({ text: large, lines: [], maximumBytes: 100 })).toEqual({
      text: large,
    });
  });

  it("keeps the title and the heading section of each named line, never a fenced heading", () => {
    const text = [
      "# Title",
      "",
      "## First",
      "Line four names `src/a.ts`.",
      "```sh",
      "# not a heading",
      "```",
      "## Second",
      ...Array.from({ length: 6 }, (_, index) => `Unrelated line ${index} pads the document.`),
      "## Third",
      "Line sixteen names `src/b.ts`.",
    ].join("\n");
    const window = freshnessDocumentWindow({ text, lines: [4, 16, 99], maximumBytes: 200 });
    expect(window.sections).toEqual([
      { startLine: 1, endLine: 1 },
      { startLine: 3, endLine: 7 },
      { startLine: 15, endLine: 16 },
    ]);
    expect(window.text).toBe(
      [
        "# Title",
        "[lines omitted]",
        "## First",
        "Line four names `src/a.ts`.",
        "```sh",
        "# not a heading",
        "```",
        "[lines omitted]",
        "## Third",
        "Line sixteen names `src/b.ts`.",
      ].join("\n"),
    );
  });

  it("narrows sections over the bound to the blank-line block of each named line", () => {
    const text = [
      "# Title",
      "",
      "Intro one.",
      "",
      "Target paragraph line one.",
      "Target paragraph line two names `src/a.ts`.",
      "",
      ...Array.from({ length: 40 }, (_, index) => `Other paragraph ${index}.\n`),
    ].join("\n");
    const window = freshnessDocumentWindow({ text, lines: [6], maximumBytes: 200 });
    expect(window.sections).toEqual([
      { startLine: 1, endLine: 1 },
      { startLine: 5, endLine: 6 },
    ]);
    expect(window.text).toBe(
      [
        "# Title",
        "[lines omitted]",
        "Target paragraph line one.",
        "Target paragraph line two names `src/a.ts`.",
        "[lines omitted]",
      ].join("\n"),
    );
  });
});

describe("freshness named lines", () => {
  const finding = (
    paths: string[],
    references: Array<{ target: string; line: number }> = [],
  ): DocumentFreshnessFindingV1 =>
    ({
      suspicions: [],
      references: references.map((reference) => ({
        ...reference,
        resolved: true,
        neverTracked: false,
      })),
      connectedPathChanges: paths.map((path) => ({ path, renamedTo: null })),
    }) as unknown as DocumentFreshnessFindingV1;

  it("names a line that writes a changed path or one of its directories as a whole path", () => {
    const text = [
      "# Host",
      "The contract lives in `packages/host/src/`.",
      "See packages/host/src for the rest.",
      "Not packages/host/srcs, nor vendor/packages/host/src, nor packages/host/src-old.",
      "The file packages/host/src/a.ts changed.",
      "Only the package packages/host is named here.",
    ].join("\n");
    expect(freshnessNamedLines(finding(["packages/host/src/a.ts"]), text)).toEqual([2, 3, 5, 6]);
  });

  it("names a reference to a changed path's directory, and nothing for a one-segment path", () => {
    expect(
      freshnessNamedLines(
        finding(["packages/host/src/a.ts"], [{ target: "packages/host/src/", line: 9 }]),
        "# Host\n",
      ),
    ).toEqual([9]);
    expect(freshnessNamedLines(finding(["src/a.ts"]), "# A\nThe src directory.\n")).toEqual([]);
  });
});

/** The sentence only a review of one page of a split request is told (ADR-0754). */
const PAGE_SENTENCE = "This request is one page, named by untrustedSourceData.page";
/** The removed and added lines of a unified diff, without its file header. */
const changedLines = (diff: string) =>
  diff.split("\n").filter((line) => /^[-+]/u.test(line) && !/^(?:---|\+\+\+) /u.test(line));

describe("freshness request pages", () => {
  const hash = (path: string) => `sha256:${Buffer.from(path).toString("hex").padEnd(64, "0")}`;
  const change = (path: string, diff: string, renamedTo: string | null = null) => ({
    path,
    beforeHash: hash(path),
    afterHash: renamedTo === null ? hash(`${path}!`) : null,
    disposition: renamedTo === null ? "modified" : "renamed",
    renamedTo,
    diff,
    excerpts: [],
  });
  /** Three paths of one large diff each, and `src/old.ts` renamed with a replacement. */
  function renamedBundle(): FreshnessEvidenceBundleV1 {
    const big = (name: string) => change(`src/${name}.ts`, `+${name}\n`.repeat(1_500));
    const evidence = ["src/a.ts", "src/b.ts", "src/c.ts", "src/new.ts", "src/old.ts", "lib/old.ts"];
    return {
      schemaVersion: 1,
      kind: "document_freshness.evidence_bundle",
      document: { path: "docs/specs/parts.md", hash: hash("doc"), text: "# Parts\n" },
      reasons: [],
      suspicions: [],
      unresolvedReferences: [],
      changedPaths: [big("a"), change("src/old.ts", "+moved\n", "src/new.ts"), big("b"), big("c")],
      deletedPaths: [
        {
          path: "src/old.ts",
          lastRevision: null,
          deletedInCommit: null,
          replacements: [
            { path: "lib/old.ts", hash: hash("lib/old.ts"), reason: "basename", excerpt: "old" },
          ],
        },
      ],
      relatedDocuments: [],
      evidence: evidence.map((path) => ({ path, hash: hash(path) })),
      evidenceTruncated: false,
      directories: [],
      coverage: { status: "ready", selectedCount: 6, omittedCount: 0, nextCursor: null },
      writingContract: { writingPolicyId: "writing_en-human", contractHash: hash("contract") },
      instructions: "",
    };
  }

  it("keeps a renamed path's changed and deleted entries and its replacement on one page", () => {
    const bundle = renamedBundle();
    // One large diff and the small entries fit a page; two large diffs do not.
    const one = { ...bundle, changedPaths: bundle.changedPaths.slice(0, 2) };
    const bound = freshnessGenerationRequestBytes(one) + 200;
    const pages = freshnessRequestPages(bundle, bound)!;
    expect(pages.map((page) => page.page)).toEqual([
      { number: 1, count: 3 },
      { number: 2, count: 3 },
      { number: 3, count: 3 },
    ]);
    const moved = ["src/new.ts", "src/old.ts", "lib/old.ts"];
    const [renamed, ...others] = [...pages].sort(
      (left, right) => Number(right.deletedPaths.length > 0) - Number(left.deletedPaths.length > 0),
    );
    expect(renamed!.changedPaths.map((entry) => entry.path)).toContain("src/old.ts");
    expect(renamed!.deletedPaths.map((entry) => entry.path)).toEqual(["src/old.ts"]);
    expect(renamed!.evidence.map((item) => item.path)).toEqual(expect.arrayContaining(moved));
    for (const page of others) {
      expect(page.changedPaths.map((entry) => entry.path)).not.toContain("src/old.ts");
      expect(page.deletedPaths).toEqual([]);
      for (const path of moved) expect(page.evidence.map((item) => item.path)).not.toContain(path);
    }
    // Each page's coverage counts its own evidence.
    for (const page of pages) {
      expect(page.coverage).toMatchObject({ status: "ready" });
      expect(page.coverage.selectedCount).toBe(page.evidence.length);
    }
    expect(bundle.coverage.selectedCount).toBe(6);
    // Only a page's review is told it sees one page; a whole request's is not.
    expect(freshnessAssessmentReviewPrompt(pages[0]!)).toContain(PAGE_SENTENCE);
    expect(freshnessAssessmentReviewPrompt(bundle)).not.toContain(PAGE_SENTENCE);
  });

  it("joins the pages' explanations while they fit, and keeps the first alone otherwise", () => {
    expect(freshnessPagedExplanation(["a", "b", "c"])).toBe("a\nb\nc");
    const long = "x".repeat(600);
    expect(freshnessPagedExplanation([long, long, "c"])).toBe(long);
    expect(freshnessPagedExplanation(["a", long, long])).toBe(`a\n${long}`);
  });

  it("reviews a no-change while today's budget pays one page, whatever its pages", () => {
    const policy = { maximumTokensPerCandidate: 30_000, maximumTokensPerDay: 150_000 };
    const pending = {
      state: "generated",
      operation: "no_change_needed",
      requestPages: 8,
    } as DocumentFreshnessCandidateV1;
    // ADR-0791: the pages today cannot pay are reviewed on a later day.
    expect(freshnessReviewDue(pending, 120_000, policy)).toBe(true);
    expect(freshnessReviewDue(pending, 120_001, policy)).toBe(false);
    const { requestPages: _, ...single } = pending;
    expect(freshnessReviewDue(single as DocumentFreshnessCandidateV1, 120_000, policy)).toBe(true);
    expect(freshnessReviewDue({ ...pending, state: "verified" }, 0, policy)).toBe(false);
  });
});

describe("freshness request bound", () => {
  /** Two commits that change `src/flag.ts`, queued against a large `docs/specs/flag.md`. */
  async function largeDocument(
    f: FreshnessFixture,
    input: {
      opening: string;
      changedValues: number;
      values?: number;
      suspicionLine?: number;
      sections?: number;
    },
  ) {
    const document = `# Flag\n\n${input.opening}\n\n${filler(input.sections ?? 400)}`;
    if (input.sections === undefined) expect(Buffer.byteLength(document)).toBeGreaterThan(50_000);
    await f.write("docs/specs/flag.md", document);
    const values = (changed: boolean) =>
      Array.from(
        { length: input.values ?? 330 },
        (_, index) => `export const v${index} = ${changed && index < input.changedValues ? 2 : 1};`,
      ).join("\n");
    await f.write("src/flag.ts", `${values(false)}\n`);
    await f.commit("add the flag document", "2023-01-02T00:00:00Z");
    await f.write("src/flag.ts", `${values(true)}\n`);
    await f.commit("change the flag");
    await f.queueSuspicion("docs/specs/flag.md", "src/flag.ts", null, input.suspicionLine ?? 0);
  }

  async function setBudget(f: FreshnessFixture, documentFreshness: Record<string, number>) {
    // The fixture writes the policy as one JSON line, which YAML reads as a flow mapping.
    const policyPath = resolve(f.root, ".lervo/knowledge/policy.yaml");
    const policy = JSON.parse(await readFile(policyPath, "utf8")) as Record<string, unknown>;
    await writeFile(policyPath, JSON.stringify({ ...policy, documentFreshness }));
  }

  async function bundleOf(f: FreshnessFixture, bundleHash: string) {
    const bytes = await f.storage.artifacts.get(`lervo-cas://sha256/${bundleHash.slice(7)}`);
    return JSON.parse(new TextDecoder().decode(bytes)) as FreshnessEvidenceBundleV1;
  }

  async function candidateCalls(f: FreshnessFixture) {
    return (await f.providerCalls()).filter((call) => call.task === "document_freshness_candidate");
  }

  /**
   * Each section part goes with every piece of `diff`, at least two, and each page carries one
   * piece. Returns how many section parts the pages have.
   */
  function expectEveryPieceBesideEverySection(
    pages: ReadonlyArray<{
      sections?: unknown;
      change: { diff: string | null; diffPart?: { number: number; count: number } | null };
    }>,
    diff: string,
  ): number {
    const bySections = new Map<string, Array<(typeof pages)[number]>>();
    for (const page of pages) {
      const key = JSON.stringify(page.sections);
      bySections.set(key, [...(bySections.get(key) ?? []), page]);
    }
    for (const group of bySections.values()) {
      expect(group.length).toBeGreaterThanOrEqual(2);
      expect(group.map(({ change }) => change.diffPart)).toEqual(
        group.map((_, index) => ({ number: index + 1, count: group.length })),
      );
      const pieces = group.map(({ change }) => changedLines(change.diff!));
      // Together the pieces carry every changed line once, each removal beside its addition.
      expect(pieces.flat().sort()).toEqual(changedLines(diff).sort());
      for (const piece of pieces) {
        const removed = piece.filter((line) => line.startsWith("-"));
        const added = piece.filter((line) => line.startsWith("+"));
        expect(added.map((line) => `-${line.slice(1, -2)}1;`)).toEqual(removed);
      }
    }
    return bySections.size;
  }

  async function recoveries(f: FreshnessFixture) {
    return Object.values((await readFreshnessCycleState(f.root)).evidenceRecovery ?? {});
  }

  it(
    "judges a finding whose one changed path is over a request alone over pieces of its diff",
    { timeout: 120_000 },
    async () => {
      // Schema 5 records the independent assessment.
      const f = await freshnessFixture(5);
      fixtures.push(f);
      // The day holds every page; a day that cannot is pli_6f3bb543's, deferred as before.
      await setBudget(f, { maximumTokensPerCandidate: 30_000, maximumTokensPerDay: 5_000_000 });
      await f.plan({ "docs/specs/flag.md": { operation: "no_change_needed", hunks: [] } });
      // Neither the changed path nor a directory of it is written, and the suspicion is elsewhere.
      // The changed lines are one hunk whose diff does not fit beside the document, so before
      // ADR-0790 this finding was deferred with freshness_request_over_budget in every cycle. More
      // requests than these would tell the file by a list (ADR-1218).
      await largeDocument(f, { opening: "The flag equals 1.", changedValues: 180, sections: 60 });
      await f.cycle();
      await f.cycle(minutesAhead(60));

      expect(await recoveries(f)).toEqual([]);
      const calls = await candidateCalls(f);
      const [candidate] = await listFreshnessCandidates(f.root);
      expect(candidate).toMatchObject({
        operation: "no_change_needed",
        state: "verified",
        requestPages: calls.length,
      });
      expect(calls.map((call) => call.page)).toEqual(
        calls.map((_, index) => ({ number: index + 1, count: calls.length })),
      );
      // The candidate names the whole bundle, whose one diff is whole and has no part.
      const bundle = await bundleOf(f, candidate!.bundleHash);
      const [change] = bundle.changedPaths;
      expect(bundle.changedPaths).toHaveLength(1);
      expect(change).not.toHaveProperty("diffPart");
      expect(changedLines(change!.diff!)).toHaveLength(360);
      expect(calls.length).toBeLessThanOrEqual(FRESHNESS_WHOLE_CHANGE_REQUESTS);
      expectEveryPieceBesideEverySection(
        calls.map((call) => ({ sections: call.sections, change: call.diffs![0]! })),
        change!.diff!,
      );
      // Under a bound that no longer holds the document whole, its sections are split as well.
      const pages = freshnessRequestPages(bundle, freshnessRequestBytesBound(22_500))!;
      const parts = pages.map((page) => ({
        sections: page.document.sections,
        change: page.changedPaths[0]!,
      }));
      const groups = expectEveryPieceBesideEverySection(parts, change!.diff!);
      expect(groups).toBeGreaterThanOrEqual(2);
      // Sections join up to the document's share, not two pages for each of 61.
      expect(pages.length).toBeLessThanOrEqual(12);
      // The review reads the same pages and is told a page may carry one part of a diff.
      const reviews = (await f.providerCalls()).filter(
        (call) => call.task === "document_freshness_assessment_review",
      );
      expect(reviews.map((call) => call.diffs)).toEqual(calls.map((call) => call.diffs));
      for (const review of reviews) expect(review.systemPrompt).toContain("diffPart");
    },
  );

  it(
    "windows a document at the lines that write the changed path, and tells a large change by a list",
    { timeout: 120_000 },
    async () => {
      const f = await freshnessFixture(5);
      fixtures.push(f);
      // 2,000 changed lines: a diff over all the evidence bytes is never carried whole, so neither
      // the request nor its pages may carry it (ADR-1119 "Limits"). Before ADR-1218 nothing asked.
      await f.plan({ "docs/specs/flag.md": { operation: "no_change_needed", hunks: [] } });
      await largeDocument(f, {
        opening: "The flag lives in `src/flag.ts` and equals 1.",
        changedValues: 2_000,
        values: 2_000,
      });
      await f.cycle();
      await f.cycle(minutesAhead(60));

      expect(await candidateCalls(f)).toHaveLength(1);
      expect(await recoveries(f)).toEqual([]);
      const [candidate] = await listFreshnessCandidates(f.root);
      expect(candidate).toMatchObject({ operation: "no_change_needed", state: "verified" });
      const bundle = await bundleOf(f, candidate!.bundleHash);
      expect(freshnessGenerationRequestBytes(bundle)).toBeLessThanOrEqual(
        freshnessRequestBytesBound(30_000),
      );
      // Line 3 writes the path, and the title's own section holds it.
      expect(bundle.document.sections).toEqual([{ startLine: 1, endLine: 4 }]);
      expect(bundle.document.text).not.toContain("Section 399");
      const [change] = bundle.changedPaths;
      expect(change).toMatchObject({ path: "src/flag.ts", diff: null, excerpts: [] });
      expect(change!.listing).toMatchObject({ changed: 2_000 });
      expect(change!.listing!.unread).toBeGreaterThan(0);
      // The list says what it leaves out, so nothing is cut without a word.
      expect(bundle.evidenceTruncated).toBe(false);
    },
  );

  it("settles no answer over the list of a file that changed after it was asked", async () => {
    const f = await freshnessFixture(5);
    fixtures.push(f);
    await f.plan({ "docs/specs/flag.md": { operation: "no_change_needed", hunks: [] } });
    await largeDocument(f, {
      opening: "The flag lives in `src/flag.ts` and equals 1.",
      changedValues: 2_000,
      values: 2_000,
    });
    await f.cycle();
    const [asked] = await listFreshnessCandidates(f.root);
    expect(asked).toMatchObject({ operation: "no_change_needed", state: "generated" });
    await f.write("src/flag.ts", "export const v0 = 3;\n");
    await f.commit("change the flag again");
    await f.cycle(minutesAhead(60));

    const after = (await listFreshnessCandidates(f.root)).find(
      ({ candidateId }) => candidateId === asked!.candidateId,
    );
    expect(after?.state).not.toBe("verified");
  }, 120_000);

  it(
    "pages a diff over a request beside the document window in pieces, and admits no change",
    { timeout: 120_000 },
    async () => {
      const f = await freshnessFixture(5);
      fixtures.push(f);
      await setBudget(f, { maximumTokensPerCandidate: 30_000, maximumTokensPerDay: 400_000 });
      await f.plan({ "docs/specs/flag.md": { operation: "no_change_needed", hunks: [] } });
      // The 15 KiB diff fits the per-path bound but not a request beside the window: before
      // ADR-0790 excerpts replaced it, and the finding was deferred as cut evidence.
      await largeDocument(f, {
        opening: "The flag lives in `src/flag.ts` and equals 1.",
        changedValues: 330,
      });
      await f.cycle();
      // The independent review runs in a later cycle.
      await f.cycle(minutesAhead(60));

      expect(await recoveries(f)).toEqual([]);
      const calls = await candidateCalls(f);
      expect(calls.length).toBeGreaterThanOrEqual(2);
      // Every page repeats the window, and carries one part of the one diff in order.
      for (const [index, call] of calls.entries()) {
        expect(call.page).toEqual({ number: index + 1, count: calls.length });
        expect(call.sections).toEqual([{ startLine: 1, endLine: 4 }]);
        expect(call.diffs).toEqual([
          { diff: expect.any(String), diffPart: { number: index + 1, count: calls.length } },
        ]);
      }
      const [candidate] = await listFreshnessCandidates(f.root);
      expect(candidate).toMatchObject({
        operation: "no_change_needed",
        state: "verified",
        requestPages: calls.length,
      });
      const bundle = await bundleOf(f, candidate!.bundleHash);
      expect(bundle.evidenceTruncated).toBe(false);
      expect(calls.flatMap((call) => changedLines(call.diffs![0]!.diff!)).sort()).toEqual(
        changedLines(bundle.changedPaths[0]!.diff!).sort(),
      );
    },
  );

  it(
    "sends cut evidence when the finding has an unresolved reference an answer can settle",
    { timeout: 120_000 },
    async () => {
      const f = await freshnessFixture();
      fixtures.push(f);
      await largeDocument(f, {
        opening: "The flag lives in `src/flag.ts`, see [gone](../../src/gone.ts).",
        changedValues: 330,
      });
      await f.cycle();

      // A reference to a path that is gone can be settled from cut evidence, so the call is made.
      expect(await candidateCalls(f)).toHaveLength(1);
      expect(await recoveries(f)).toEqual([]);
      const [candidate] = await listFreshnessCandidates(f.root);
      const bundle = await bundleOf(f, candidate!.bundleHash);
      expect(bundle.evidenceTruncated).toBe(true);
      expect(bundle.unresolvedReferences).not.toEqual([]);
    },
  );

  it(
    "sends a windowed document with whole evidence within the bound, and admits no change",
    { timeout: 120_000 },
    async () => {
      const f = await freshnessFixture();
      fixtures.push(f);
      await largeDocument(f, {
        opening: "The flag lives in `src/flag.ts` and equals 1.",
        changedValues: 1,
      });
      await f.cycle();

      const calls = await candidateCalls(f);
      expect(calls).toEqual([expect.objectContaining({ document: "docs/specs/flag.md" })]);
      // The witness is hashes and the instruction is the system prompt; neither is source data.
      expect(calls[0]!.sourceFields).toEqual(expect.arrayContaining(["document", "evidence"]));
      expect(calls[0]!.sourceFields).not.toContain("instructions");
      expect(calls[0]!.sourceFields).not.toContain("dependencyWitness");
      const [candidate] = await listFreshnessCandidates(f.root);
      expect(candidate).toMatchObject({ operation: "no_change_needed" });
      expect(candidate!.rejection?.reasonCode).toBeUndefined();
      const bundle = await bundleOf(f, candidate!.bundleHash);
      expect(bundle.evidenceTruncated).toBe(false);
      expect(bundle.document.sections).toEqual([{ startLine: 1, endLine: 4 }]);
      expect(freshnessGenerationRequestBytes(bundle)).toBeLessThanOrEqual(
        freshnessRequestBytesBound(30_000),
      );
    },
  );

  it(
    "keeps the later paths' small diffs whole behind a large diff and a large replacement",
    { timeout: 120_000 },
    async () => {
      const f = await freshnessFixture();
      fixtures.push(f);
      await setBudget(f, { maximumTokensPerCandidate: 200_000, maximumTokensPerDay: 1_000_000 });
      // Forty lines are one excerpt: 60 KiB for the first path, 40 KiB for the replacement.
      const wide = (width: number, value: number) =>
        Array.from(
          { length: 40 },
          (_, index) => `export const w${index} = "${"x".repeat(width)}${value}";`,
        ).join("\n");
      const lines = (prefix: string, count: number, value: number) =>
        Array.from(
          { length: count },
          (_, index) => `export const ${prefix}${index} = ${value};`,
        ).join("\n");
      await f.write("docs/specs/multi.md", "# Multi\n\nThe parts change together.\n");
      await f.write("src/a-big.ts", `${wide(1_500, 1)}\n`);
      await f.write("src/b-gone.ts", "export const gone = 1;\n");
      await f.write("lib/b-gone.ts", `${wide(1_000, 1)}\n`);
      await f.write("src/c.ts", `${lines("c", 200, 1)}\n`);
      await f.write("src/d.ts", `${lines("d", 200, 1)}\n`);
      await f.commit("add the parts", "2023-01-02T00:00:00Z");
      await f.write("src/a-big.ts", `${wide(1_500, 2)}\n`);
      await f.remove("src/b-gone.ts");
      await f.write("src/c.ts", `${lines("c", 200, 2)}\n`);
      await f.write("src/d.ts", `${lines("d", 200, 2)}\n`);
      await f.commit("change the parts");
      await f.queueSuspicion(
        "docs/specs/multi.md",
        ["src/a-big.ts", "src/b-gone.ts", "src/c.ts", "src/d.ts"],
        null,
        0,
      );
      await f.cycle();

      // The large diff is told by a list (ADR-1218), so all four are asked together.
      const [candidate] = await listFreshnessCandidates(f.root);
      const bundle = await bundleOf(f, candidate!.bundleHash);
      const evidencePaths = new Set(bundle.evidence.map((item) => item.path));
      for (const path of ["src/a-big.ts", "src/b-gone.ts", "src/c.ts", "src/d.ts"])
        expect(evidencePaths, path).toContain(path);
      // A replacement competes with the paths still to read, so neither it nor the list of the
      // first diff starves them.
      const changed = Object.fromEntries(
        bundle.changedPaths.map((change) => [change.path, change]),
      );
      // None of its lines fits the list, which says so.
      expect(changed["src/a-big.ts"]).toMatchObject({
        diff: null,
        listing: { changed: 40, unread: 40, shown: "" },
      });
      expect(changed["src/c.ts"]!.diff).toContain("+export const c199 = 2;");
      expect(changed["src/d.ts"]!.diff).toContain("+export const d199 = 2;");
      expect(bundle.deletedPaths.map((change) => change.path)).toEqual(["src/b-gone.ts"]);
    },
  );

  const pagedPaths = ["src/p0.ts", "src/p1.ts", "src/p2.ts", "src/p3.ts"];

  /** Four changed paths whose whole diffs together are over the request bound, each within it. */
  async function pagedChanges(f: FreshnessFixture) {
    const lines = (prefix: string, value: number) =>
      Array.from({ length: 150 }, (_, index) => `export const ${prefix}${index} = ${value};`).join(
        "\n",
      );
    await f.write("docs/specs/paged.md", "# Paged\n\nThe parts change together.\n");
    for (const [index, path] of pagedPaths.entries())
      await f.write(path, `${lines(`p${index}_`, 1)}\n`);
    await f.commit("add the parts", "2023-01-02T00:00:00Z");
    for (const [index, path] of pagedPaths.entries())
      await f.write(path, `${lines(`p${index}_`, 2)}\n`);
    await f.commit("change the parts");
    await f.queueSuspicion("docs/specs/paged.md", pagedPaths, null, 0);
  }

  it(
    "settles no_change_needed over pages of whole diffs when all of them are over the bound",
    { timeout: 120_000 },
    async () => {
      // Schema 5 records the independent assessment.
      const f = await freshnessFixture(5);
      fixtures.push(f);
      // Each call reports 9,300 tokens: four pages together are over one candidate's 30,000, each
      // within it, and the day holds four pages' generation and review.
      await setBudget(f, { maximumTokensPerCandidate: 30_000, maximumTokensPerDay: 400_000 });
      await f.plan({
        "docs/specs/paged.md": { operation: "no_change_needed", hunks: [], inputTokens: 9_000 },
      });
      await pagedChanges(f);
      await f.cycle();
      await f.cycle(minutesAhead(60));

      const calls = await candidateCalls(f);
      expect(calls.length).toBeGreaterThanOrEqual(2);
      // Each page is numbered, and each changed path is on exactly one page.
      expect(calls.map((call) => call.page)).toEqual(
        calls.map((_, index) => ({ number: index + 1, count: calls.length })),
      );
      expect(calls.flatMap((call) => call.paths).sort()).toEqual(pagedPaths);
      expect(await recoveries(f)).toEqual([]);
      const [candidate] = await listFreshnessCandidates(f.root);
      expect(candidate).toMatchObject({
        operation: "no_change_needed",
        state: "verified",
        requestPages: calls.length,
        tokensObserved: 2 * calls.length * 9_300,
      });
      // The independent review is asked over the same pages.
      const reviews = (await f.providerCalls()).filter(
        (call) => call.task === "document_freshness_assessment_review",
      );
      expect(reviews.map((call) => call.page)).toEqual(calls.map((call) => call.page));
      // Each review is told it reads one page, whose coverage counts the page's own evidence.
      for (const review of [...calls, ...reviews]) {
        expect(review.selectedCount).toBe(review.evidenceCount);
        expect(review.evidenceCount).toBeLessThan(pagedPaths.length);
      }
      for (const review of reviews) expect(review.systemPrompt).toContain(PAGE_SENTENCE);
      // The candidate names the whole bundle: every diff whole, nothing cut, over the bound.
      const bundle = await bundleOf(f, candidate!.bundleHash);
      expect(bundle.evidenceTruncated).toBe(false);
      expect(bundle.page).toBeUndefined();
      expect(freshnessGenerationRequestBytes(bundle)).toBeGreaterThan(
        freshnessRequestBytesBound(30_000),
      );
      for (const [index, change] of bundle.changedPaths.entries())
        expect(change.diff).toContain(`+export const p${index}_149 = 2;`);
    },
  );

  it(
    "asks and reviews pages that cost more than a day's budget over several days",
    { timeout: 180_000 },
    async () => {
      // Schema 5 records the independent assessment.
      const f = await freshnessFixture(5);
      fixtures.push(f);
      // Four pages cost 120,000 tokens; other documents leave 45,000 of each day, which pays two
      // pages of 9,300 tokens before a third page's 30,000 budget is over what is left.
      const left = 45_000;
      const spentByOthers = TOKENS_PER_DAY - left;
      await setBudget(f, {
        maximumTokensPerCandidate: 30_000,
        maximumTokensPerDay: TOKENS_PER_DAY,
      });
      await f.plan({
        "docs/specs/paged.md": { operation: "no_change_needed", hunks: [], inputTokens: 9_000 },
      });
      await pagedChanges(f);
      await startDay(f, left);
      let at = testNow();
      // A new day's budget, written in place: the fixture's authority lease ends within a day.
      const nextDay = async () => {
        await startDay(f, left);
        at += 60_000;
        await f.cycle(new Date(at));
      };
      const pages = (calls: Array<{ page?: unknown }>) => calls.map((call) => call.page);
      const reviewCalls = async () =>
        (await f.providerCalls()).filter(
          (call) => call.task === "document_freshness_assessment_review",
        );

      // Day one asks two pages and keeps their answers for the finding.
      await f.cycle(new Date(at));
      expect(pages(await candidateCalls(f))).toEqual([
        { number: 1, count: 4 },
        { number: 2, count: 4 },
      ]);
      expect(await listFreshnessCandidates(f.root)).toEqual([]);
      expect(await recoveries(f)).toEqual([]);
      const first = await readFreshnessCycleState(f.root);
      expect(first.budget.tokensUsed).toBe(spentByOthers + 2 * 9_300);
      const [carried] = Object.values(first.pageAnswers ?? {});
      expect(carried).toMatchObject({ tokensObserved: 2 * 9_300 });
      expect(carried!.answers).toHaveLength(2);

      // Day two asks only the other two pages, and the candidate is charged for all four.
      await nextDay();
      expect(pages(await candidateCalls(f))).toEqual(
        [1, 2, 3, 4].map((number) => ({ number, count: 4 })),
      );
      const [generated] = await listFreshnessCandidates(f.root);
      expect(generated).toMatchObject({
        operation: "no_change_needed",
        state: "generated",
        requestPages: 4,
        tokensObserved: 4 * 9_300,
      });
      expect((await readFreshnessCycleState(f.root)).pageAnswers).toBeUndefined();
      // Day two's 18,600 tokens leave less than one review page.
      await f.cycle(new Date((at += 60_000)));
      expect(await reviewCalls()).toEqual([]);

      // Day three reviews two pages and keeps them on the candidate; day four reviews the rest.
      await nextDay();
      expect(pages(await reviewCalls())).toEqual([
        { number: 1, count: 4 },
        { number: 2, count: 4 },
      ]);
      const [halfReviewed] = await listFreshnessCandidates(f.root);
      expect(halfReviewed).toMatchObject({ state: "generated", tokensObserved: 6 * 9_300 });
      expect(halfReviewed!.reviewedPages).toHaveLength(2);
      await nextDay();
      expect(pages(await reviewCalls())).toEqual(
        [1, 2, 3, 4].map((number) => ({ number, count: 4 })),
      );
      const [candidate] = await listFreshnessCandidates(f.root);
      expect(candidate).toMatchObject({
        operation: "no_change_needed",
        state: "verified",
        tokensObserved: 8 * 9_300,
      });
      expect(await candidateCalls(f)).toHaveLength(4);
    },
  );

  it(
    "skips a finding today's budget cannot pay one page for, and asks it once a budget can",
    { timeout: 120_000 },
    async () => {
      const f = await freshnessFixture(5);
      fixtures.push(f);
      await pagedChanges(f);
      // 125,000 of the day's 150,000 are spent: not one page's 30,000 is left.
      const state = await readFreshnessCycleState(f.root);
      const day = new Date(testNow()).toISOString().slice(0, 10);
      await writeFreshnessCycleState(f.root, {
        ...state,
        budget: { day, tokensUsed: 125_000, attempts: 0, verified: 0 },
      });
      await f.cycle();

      expect(await candidateCalls(f)).toEqual([]);
      expect(await recoveries(f)).toEqual([]);
      expect(
        f.eventsOf("document.freshness.cycle.completed").at(-1)?.payload.skippedForBudget,
      ).toBe(1);
      // A new day's budget, written in place: the fixture's authority lease ends within a day.
      const skipped = await readFreshnessCycleState(f.root);
      await writeFreshnessCycleState(f.root, {
        ...skipped,
        observationKey: null,
        budget: { day, tokensUsed: 0, attempts: 0, verified: 0 },
      });
      await f.cycle(new Date(testNow() + 60_000));
      expect(await candidateCalls(f)).toHaveLength(4);
    },
  );

  it("builds an edit from the page that proposed it, alone", { timeout: 120_000 }, async () => {
    const f = await freshnessFixture(5);
    fixtures.push(f);
    await f.plan({
      "docs/specs/paged.md": {
        operation: "edit",
        hunks: [
          {
            before: "The parts change together.",
            after: "The parts change apart.",
            evidencePaths: ["src/p0.ts"],
          },
        ],
      },
    });
    await pagedChanges(f);
    await f.cycle();

    const calls = await candidateCalls(f);
    expect(calls.map((call) => call.page)).toEqual([{ number: 1, count: 4 }]);
    const [candidate] = await listFreshnessCandidates(f.root);
    expect(candidate).toMatchObject({ operation: "edit" });
    expect(candidate!.requestPages).toBeUndefined();
    // The candidate names the page it was answered from, so its checks read that request.
    const bundle = await bundleOf(f, candidate!.bundleHash);
    expect(bundle.page).toEqual({ number: 1, count: 4 });
    expect(bundle.changedPaths.map((change) => change.path)).toEqual(["src/p0.ts"]);
    expect(candidate!.evidenceCount).toBe(bundle.evidence.length);
  });

  it(
    "stops at a page whose call used more than one candidate's budget",
    { timeout: 120_000 },
    async () => {
      const f = await freshnessFixture(5);
      fixtures.push(f);
      // One call reports 31,300 tokens, over the default 30,000 a candidate may use.
      await f.plan({
        "docs/specs/paged.md": { operation: "no_change_needed", hunks: [], inputTokens: 31_000 },
      });
      await pagedChanges(f);
      await f.cycle();

      const calls = await candidateCalls(f);
      expect(calls.map((call) => call.page)).toEqual([{ number: 1, count: 4 }]);
      const [candidate] = await listFreshnessCandidates(f.root);
      expect(candidate!.requestPages).toBeUndefined();
      expect(candidate!.tokensObserved).toBe(31_300);
      expect((await bundleOf(f, candidate!.bundleHash)).page).toEqual({ number: 1, count: 4 });
    },
  );
});
