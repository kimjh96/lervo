import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { DocumentFreshnessFindingV1 } from "@lervo/repository-knowledge";

import { freshnessNamedLines } from "../src/freshness-document-anchors.js";
import { freshnessDocumentWindow } from "../src/freshness-document-window.js";
import type { FreshnessEvidenceBundleV1 } from "../src/freshness-evidence-bundle.js";
import { freshnessGenerationRequestBytes } from "../src/freshness-generation.js";
import { freshnessRequestBytesBound } from "../src/freshness-request-bound.js";
import { listFreshnessCandidates, readFreshnessCycleState } from "../src/freshness-state-store.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";
import { testNow } from "./utc-day-clock.js";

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

describe("freshness request bound", () => {
  /** Two commits that change `src/flag.ts`, queued against a large `docs/specs/flag.md`. */
  async function largeDocument(
    f: FreshnessFixture,
    input: { opening: string; changedValues: number; suspicionLine?: number },
  ) {
    const document = `# Flag\n\n${input.opening}\n\n${filler(400)}`;
    expect(Buffer.byteLength(document)).toBeGreaterThan(50_000);
    await f.write("docs/specs/flag.md", document);
    const values = (changed: boolean) =>
      Array.from(
        { length: 330 },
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

  async function recoveries(f: FreshnessFixture) {
    return Object.values((await readFreshnessCycleState(f.root)).evidenceRecovery ?? {});
  }

  it(
    "defers a large document whose finding names no line, without a call, and keeps the reason",
    { timeout: 120_000 },
    async () => {
      const f = await freshnessFixture();
      fixtures.push(f);
      // Neither the changed path nor a directory of it is written, and the suspicion is elsewhere.
      await largeDocument(f, { opening: "The flag equals 1.", changedValues: 330 });
      await f.cycle();
      await f.cycle(new Date(testNow() + 60 * 60_000));

      expect(await candidateCalls(f)).toEqual([]);
      expect(await listFreshnessCandidates(f.root)).toEqual([]);
      expect(await recoveries(f)).toEqual([
        expect.objectContaining({
          attempts: 2,
          nextCursor: null,
          reason: "freshness_request_over_budget",
        }),
      ]);
    },
  );

  it(
    "windows a document at the lines that write the changed path, and defers cut evidence",
    { timeout: 120_000 },
    async () => {
      const f = await freshnessFixture();
      fixtures.push(f);
      await largeDocument(f, {
        opening: "The flag lives in `src/flag.ts` and equals 1.",
        changedValues: 330,
      });
      await f.cycle();

      // A no-change call on cut evidence would spend tokens on an answer that cannot be admitted.
      expect(await candidateCalls(f)).toEqual([]);
      expect(await listFreshnessCandidates(f.root)).toEqual([]);
      const [recovery] = await recoveries(f);
      expect(recovery).toMatchObject({ attempts: 1, reason: "freshness_evidence_truncated" });
      const bundle = await bundleOf(f, recovery!.receiptHash);
      expect(freshnessGenerationRequestBytes(bundle)).toBeLessThanOrEqual(
        freshnessRequestBytesBound(30_000),
      );
      // Line 3 writes the path, and the title's own section holds it.
      expect(bundle.document.sections).toEqual([{ startLine: 1, endLine: 4 }]);
      expect(bundle.document.text).not.toContain("Section 399");
      // The 15 KiB diff fits the evidence ceiling alone but not the request; excerpts replace it.
      expect(bundle.changedPaths).toEqual([
        expect.objectContaining({ path: "src/flag.ts", diff: null }),
      ]);
      expect(bundle.evidenceTruncated).toBe(true);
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

      expect(await candidateCalls(f)).toEqual([]);
      const [recovery] = await recoveries(f);
      expect(recovery).toMatchObject({ reason: "freshness_evidence_truncated" });
      const bundle = await bundleOf(f, recovery!.receiptHash);
      const evidencePaths = new Set(bundle.evidence.map((item) => item.path));
      for (const path of ["src/a-big.ts", "src/b-gone.ts", "src/c.ts", "src/d.ts"])
        expect(evidencePaths, path).toContain(path);
      // Each path read gets an equal share of the free bytes, and a replacement competes with
      // the paths still to read, so neither the first diff nor the replacement starves them.
      const changed = Object.fromEntries(
        bundle.changedPaths.map((change) => [change.path, change]),
      );
      expect(changed["src/a-big.ts"]).toMatchObject({ diff: null });
      expect(changed["src/a-big.ts"]!.excerpts.length).toBeGreaterThan(0);
      expect(changed["src/c.ts"]!.diff).toContain("+export const c199 = 2;");
      expect(changed["src/d.ts"]!.diff).toContain("+export const d199 = 2;");
      expect(bundle.deletedPaths.map((change) => change.path)).toEqual(["src/b-gone.ts"]);
    },
  );
});
