import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  freshnessDocumentPartWindow,
  freshnessDocumentParts,
  type FreshnessDocumentLine,
} from "../src/freshness-document-pages.js";
import { freshnessDocumentWindow } from "../src/freshness-document-window.js";
import type { FreshnessEvidenceBundleV1 } from "../src/freshness-evidence-bundle.js";
import { freshnessGenerationRequestBytes } from "../src/freshness-generation.js";
import { freshnessRequestBytesBound } from "../src/freshness-request-bound.js";
import { freshnessRequestPages } from "../src/freshness-request-pages.js";
import { listFreshnessCandidates, readFreshnessCycleState } from "../src/freshness-state-store.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";
import { minutesAhead } from "./utc-day-clock.js";

const fixtures: FreshnessFixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const sections = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    [
      `## Section ${index}`,
      "",
      `Paragraph ${index} explains a part of the system in plain words that never change here.`,
      "It keeps going for a while so that the whole document is far larger than its window.",
      "",
    ].join("\n"),
  ).join("\n");

const numbers = (lines: readonly FreshnessDocumentLine[]) => lines.map((line) => line.number);
const bytes = (lines: readonly FreshnessDocumentLine[]) =>
  Buffer.byteLength(lines.map((line) => line.text).join("\n"));
/** The one-based lines each range of `ranges` holds. */
const covered = (ranges: ReadonlyArray<{ startLine: number; endLine: number }>) =>
  ranges.flatMap((range) =>
    Array.from({ length: range.endLine - range.startLine + 1 }, (_, i) => range.startLine + i),
  );

describe("freshness document parts", () => {
  it("cuts a whole document into heading sections within the bound, after its title", () => {
    const text = `# Title\n\nIntro.\n\n${sections(6)}`;
    const parts = freshnessDocumentParts({ text }, 200)!;
    expect(parts.title).toEqual({ number: 1, text: "# Title" });
    const lines = text.split("\n").length;
    // Every line but the title is in exactly one part, in document order.
    expect(parts.parts.flatMap(numbers)).toEqual(
      Array.from({ length: lines - 1 }, (_, i) => i + 2),
    );
    for (const part of parts.parts) expect(bytes(part)).toBeLessThanOrEqual(200);
    // A part never starts inside a section: each after the intro starts at its heading.
    for (const part of parts.parts.slice(1)) expect(part[0]!.text).toMatch(/^## Section \d+$/u);
    expect(parts.continues).toBe(false);
  });

  it("cuts a section over the bound at blank lines, and a paragraph over it at line ends", () => {
    const long = Array.from({ length: 8 }, (_, i) => `Long paragraph line ${i} with words.`);
    const text = ["# Title", "## Only", "Short one.", "", ...long, "", "Short two."].join("\n");
    const parts = freshnessDocumentParts({ text }, 80)!;
    for (const part of parts.parts) expect(bytes(part)).toBeLessThanOrEqual(80);
    expect(parts.parts.flatMap(numbers)).toEqual(
      Array.from({ length: text.split("\n").length - 1 }, (_, i) => i + 2),
    );
    // The long paragraph is cut between its lines, and the pieces are packed up to the bound.
    expect(parts.parts.length).toBeGreaterThanOrEqual(3);
    expect(parts.parts[0]!.slice(0, 3).map((line) => line.text)).toEqual([
      "## Only",
      "Short one.",
      "",
    ]);
    expect(parts.parts.some((part) => part[0]!.text.startsWith("Long paragraph line"))).toBe(true);
  });

  it("reads a windowed document back to its line numbers, and renders a page window of it", () => {
    const text = `# Title\n\n${sections(30)}`;
    const named = [8, 63, 64];
    const window = freshnessDocumentWindow({ text, lines: named, maximumBytes: 300 });
    expect(window.sections).toBeDefined();
    const parts = freshnessDocumentParts(window, 100)!;
    const original = text.split("\n");
    for (const line of parts.parts.flat()) expect(line.text).toBe(original[line.number - 1]);
    expect(parts.parts.flatMap(numbers)).toEqual(covered(window.sections!).slice(1));
    expect(parts.continues).toBe(true);

    // A page window of the second part repeats the title and marks the lines around it omitted.
    const page = freshnessDocumentPartWindow(parts, parts.parts[1]!);
    expect(page.sections[0]).toEqual({ startLine: 1, endLine: 1 });
    expect(covered(page.sections).slice(1)).toEqual(numbers(parts.parts[1]!));
    const pageText = page.text.split("\n");
    expect(pageText[0]).toBe("# Title");
    expect(pageText[1]).toBe("[lines omitted]");
    expect(pageText.at(-1)).toBe("[lines omitted]");
    expect(freshnessDocumentParts(page, 100)!.parts.flatMap(numbers)).toEqual(
      numbers(parts.parts[1]!),
    );
  });

  it("refuses a window whose text does not match its sections", () => {
    expect(
      freshnessDocumentParts(
        {
          text: "# T\nbody",
          sections: [
            { startLine: 1, endLine: 1 },
            { startLine: 5, endLine: 5 },
          ],
        },
        100,
      ),
    ).toBeNull();
    expect(
      freshnessDocumentParts({ text: "# T\nbody", sections: [{ startLine: 1, endLine: 1 }] }, 100),
    ).toBeNull();
  });
});

/** The lines a page's window carries other than the title on line 1. */
const body = (page: { document: { sections?: Array<{ startLine: number; endLine: number }> } }) =>
  covered(page.document.sections!).filter((line) => line !== 1);

describe("freshness document pages", () => {
  const hash = (path: string) => `sha256:${Buffer.from(path).toString("hex").padEnd(64, "0")}`;
  function bundleOf(text: string, diffs: Record<string, string>): FreshnessEvidenceBundleV1 {
    const paths = Object.keys(diffs);
    return {
      schemaVersion: 1,
      kind: "document_freshness.evidence_bundle",
      document: { path: "docs/specs/large.md", hash: hash("doc"), text },
      reasons: [],
      suspicions: [],
      unresolvedReferences: [],
      changedPaths: paths.map((path) => ({
        path,
        beforeHash: hash(path),
        afterHash: hash(`${path}!`),
        disposition: "modified",
        renamedTo: null,
        diff: diffs[path]!,
        excerpts: [],
      })),
      deletedPaths: [],
      relatedDocuments: [],
      evidence: paths.map((path) => ({ path, hash: hash(path) })),
      evidenceTruncated: false,
      directories: [],
      coverage: { status: "ready", selectedCount: paths.length, omittedCount: 0, nextCursor: null },
      writingContract: { writingPolicyId: "writing_en-human", contractHash: hash("contract") },
      instructions: "",
    };
  }

  it("splits a document over the bound into pages of its sections, each with every path", () => {
    // The real bound: 20,000 bytes, half of them the document's share.
    const bound = freshnessRequestBytesBound(30_000);
    const text = `# Large\n\n${sections(150)}`;
    const bundle = bundleOf(text, { "src/a.ts": "+a\n", "src/b.ts": "+b\n" });
    expect(freshnessGenerationRequestBytes(bundle)).toBeGreaterThan(bound);
    const pages = freshnessRequestPages(bundle, bound)!;
    expect(pages.length).toBeGreaterThanOrEqual(2);
    expect(pages.map((page) => page.page)).toEqual(
      pages.map((_, index) => ({ number: index + 1, count: pages.length })),
    );
    const lines = text.split("\n");
    for (const page of pages) {
      expect(freshnessGenerationRequestBytes(page)).toBeLessThanOrEqual(bound);
      expect(page.document.hash).toBe(bundle.document.hash);
      expect(page.document.sections![0]!.startLine).toBe(1);
      expect(page.document.text.split("\n")[0]).toBe("# Large");
      expect(page.changedPaths).toEqual(bundle.changedPaths);
      expect(page.evidence).toEqual(bundle.evidence);
      expect(page.coverage).toEqual(bundle.coverage);
      // Each carried line is the document's own line at its number.
      const carried = freshnessDocumentParts(page.document, bound)!;
      for (const line of [carried.title!, ...carried.parts.flat()])
        expect(line.text).toBe(lines[line.number - 1]);
    }
    // Together the pages carry every line once, besides the title each repeats.
    expect(pages.flatMap((page) => body(page))).toEqual(
      Array.from({ length: lines.length - 1 }, (_, i) => i + 2),
    );
  });

  it("splits the paths of a part that cannot carry all of them over pages of that part", () => {
    const bound = freshnessRequestBytesBound(30_000);
    const text = `# Large\n\n${sections(150)}`;
    // Each path's evidence fits beside a few sections; both together fit beside none.
    const big = (name: string) => `+${name}\n`.repeat(3_000);
    const bundle = bundleOf(text, { "src/a.ts": big("a"), "src/b.ts": big("b") });
    const pages = freshnessRequestPages(bundle, bound)!;
    expect(pages).not.toBeNull();
    for (const page of pages) {
      expect(freshnessGenerationRequestBytes(page)).toBeLessThanOrEqual(bound);
      expect(page.coverage).toMatchObject({
        status: "ready",
        selectedCount: page.changedPaths.length,
      });
    }
    for (const page of pages) expect(page.changedPaths).toHaveLength(1);
    // Sections that cannot carry both paths share a page while each path still fits beside them
    // whole, rather than every section going over two pages of its own.
    expect(pages.length).toBeLessThan(150);
    for (const page of pages)
      expect(page.document.text.match(/^## /gmu)!.length).toBeGreaterThan(1);
    // Every line goes with each path exactly once.
    const byPath = (path: string) =>
      pages
        .filter((page) => page.changedPaths.some((changed) => changed.path === path))
        .flatMap((page) => body(page));
    const lines = Array.from({ length: text.split("\n").length - 1 }, (_, i) => i + 2);
    expect(byPath("src/a.ts")).toEqual(lines);
    expect(byPath("src/b.ts")).toEqual(lines);
  });

  it("repeats the removed code names and their evidence on every page of paths", () => {
    const bound = freshnessRequestBytesBound(30_000);
    const heldIn = "src/held.ts";
    const big = (name: string) => `+${name}\n`.repeat(3_000);
    const plain = bundleOf("# Small\n", { "src/a.ts": big("a"), "src/b.ts": big("b") });
    const removedNames = [
      { name: "admitFinding", line: 1, heldIn, writtenIn: "c".repeat(40), removals: [] },
    ];
    const held = { path: heldIn, hash: hash(heldIn) };
    const named = { ...plain, removedNames, evidence: [...plain.evidence, held] };
    const pages = freshnessRequestPages(named, bound)!;
    expect(pages.map((page) => page.changedPaths.length)).toEqual([1, 1]);
    for (const page of pages) {
      expect(page.removedNames).toEqual(removedNames);
      expect(page.evidence).toContainEqual(held);
      expect(page.coverage.status).toBe("ready");
    }
    const statuses = (withoutEvidence: { paths: string[]; names: string[] }) =>
      freshnessRequestPages({ ...named, withoutEvidence }, bound)!.map(
        (page) => page.coverage.status,
      );
    // A name whose evidence did not fit the bundle is not covered by any of its pages, also when
    // another question's evidence stands at the path that held it.
    expect(statuses({ paths: [], names: ["rankFinding"] })).toEqual(["incomplete", "incomplete"]);
    expect(statuses({ paths: ["src/b.ts"], names: [] })).toEqual(["ready", "incomplete"]);
  });

  it("splits into smaller parts when one part does not fit beside a path", () => {
    const bound = freshnessRequestBytesBound(30_000);
    // One paragraph of about 9,000 bytes is one part, within the 10,000-byte document share, but
    // not beside this path's evidence.
    const paragraph = Array.from({ length: 100 }, (_, i) =>
      `Line ${i} of one long paragraph.`.padEnd(89, "."),
    );
    const text = `# Large\n\n## Big\n\n${paragraph.join("\n")}\n\n${sections(60)}`;
    const bundle = bundleOf(text, { "src/a.ts": "+a\n".repeat(3_000) });
    const pages = freshnessRequestPages(bundle, bound) ?? [];
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages)
      expect(freshnessGenerationRequestBytes(page)).toBeLessThanOrEqual(bound);
    // One row of a path's diff that is over the bound alone is never split.
    const row = bundleOf(text, { "src/a.ts": `+${"a".repeat(bound)}\n` });
    expect(freshnessRequestPages(row, bound)).toBeNull();
    // With a small path the same document pages.
    expect(freshnessRequestPages(bundleOf(text, { "src/a.ts": "+a\n" }), bound)).not.toBeNull();
  });

  it("tells beside each part what became of the files that part names (ADR-1134)", () => {
    const bound = freshnessRequestBytesBound(30_000);
    const says = {
      "wait-clock.ts": "The clock is `wait-clock.ts`.",
      "history-reader.mjs": "The history reader reads it back.",
      queue: "What waits stands in the `queue`.",
      "plain-token.ts": "A token comes from `plain-token.ts`.",
    };
    const text = ["# Large", ...Object.values(says)]
      .map((line, index) => `${line}\n\n${index === 0 ? "" : sections(40)}`)
      .join("\n## Next\n\n");
    const listing = {
      unread: 9,
      lines: ["src/core: 9 changed"],
      namedMore: 2,
      unchangedMore: 1,
      named: [
        { name: "wait-clock.ts", files: ["gone from src/core/wait-clock.ts"] },
        {
          name: "history-reader.mjs",
          files: ["moved and changed src/a.mjs → src/history-reader.mjs (change not read)"],
        },
        {
          name: "queue",
          files: ["modified src/web/queue.ts (change not read)", "not changed src/queue.ts"],
        },
        { name: "plain-token.ts", files: ["not changed src/core/plain-token.ts"] },
      ],
    };
    const bundle: FreshnessEvidenceBundleV1 = {
      ...bundleOf(text, { "src/a.ts": "+a\n" }),
      directories: [
        {
          path: "src",
          beforeTree: "a".repeat(40),
          afterTree: "b".repeat(40),
          examined: 10,
          omitted: 0,
          nextCursor: null,
          listing,
        },
      ],
    };
    const pages = freshnessRequestPages(bundle, bound)!;
    expect(pages.length).toBeGreaterThan(1);
    const unread = { "history-reader.mjs": "src/history-reader.mjs", queue: "src/web/queue.ts" };
    let told = 0;
    for (const { directories, document } of pages) {
      const { named = [], notRead = [], ...rest } = directories[0]!.listing!;
      const holds = (name: string) => document.text.includes(says[name as keyof typeof says]);
      expect(rest).toEqual({ unread: 9, lines: listing.lines, namedMore: 2, unchangedMore: 1 });
      expect(named).toEqual(listing.named.filter(({ name }) => holds(name)));
      // A statement can rest on an unread change without the name, so its path stands beside.
      expect(notRead).toEqual(
        Object.entries(unread).flatMap(([name, path]) => (holds(name) ? [] : [path])),
      );
      told += named.length;
    }
    expect(told).toBe(listing.named.length);
  });

  it("takes the part size that needs the fewest requests (ADR-1134)", () => {
    const bound = freshnessRequestBytesBound(30_000);
    // One long section. Beside a part of half a request only one path fits, so each part is asked
    // about twice; beside a smaller part both fit.
    const text = `# Large\n\n## Only\n\n${sections(80).replaceAll(/## Section \d+\n\n/gu, "")}`;
    const both = { "src/a.ts": "+a\n".repeat(900), "src/b.ts": "+b\n".repeat(900) };
    const pages = freshnessRequestPages(bundleOf(text, both), bound)!;
    expect(pages.map((page) => page.changedPaths.length)).toEqual([2, 2]);
    expect(pages.flatMap((page) => body(page))).toEqual(
      Array.from({ length: text.split("\n").length - 1 }, (_, i) => i + 2),
    );
  });

  it("never splits the sections of a document with unresolved references", () => {
    const bound = freshnessRequestBytesBound(30_000);
    const text = `# Large\n\n${sections(150)}`;
    // Two references far apart: no page of sections could carry both, and an edit must resolve
    // every reference in the whole document to pass references_resolve.
    const lines = text.split("\n");
    const at = (heading: string) => lines.indexOf(heading) + 3;
    const bundle: FreshnessEvidenceBundleV1 = {
      ...bundleOf(text, { "src/a.ts": "+a\n" }),
      unresolvedReferences: [
        { line: at("## Section 2"), target: "src/gone.ts", symbol: null },
        { line: at("## Section 140"), target: "src/old.ts", symbol: null },
      ],
    };
    expect(freshnessGenerationRequestBytes(bundle)).toBeGreaterThan(bound);
    expect(freshnessRequestPages(bundle, bound)).toBeNull();
    // Without them the same document pages.
    expect(freshnessRequestPages({ ...bundle, unresolvedReferences: [] }, bound)).not.toBeNull();
  });
});

describe("freshness over a document larger than a request", () => {
  const document = `# Flag\n\nThe flag equals 1.\n\n${sections(240)}`;

  /**
   * A finding on a document over 40 KiB whose suspicion names no line: one request carrying it
   * whole is estimated over 60,000 tokens, twice the candidate budget. The day holds every page.
   */
  async function largeDocumentFinding(plan: Parameters<FreshnessFixture["plan"]>[0]) {
    // Schema 5 records the independent assessment.
    const f = await freshnessFixture(5);
    fixtures.push(f);
    const policyPath = resolve(f.root, ".lervo/knowledge/policy.yaml");
    const policy = JSON.parse(await readFile(policyPath, "utf8")) as Record<string, unknown>;
    await writeFile(
      policyPath,
      JSON.stringify({
        ...policy,
        documentFreshness: { maximumTokensPerCandidate: 30_000, maximumTokensPerDay: 1_000_000 },
      }),
    );
    expect(Buffer.byteLength(document)).toBeGreaterThan(2 * freshnessRequestBytesBound(30_000));
    await f.write("docs/specs/flag.md", document);
    const values = (changed: boolean) =>
      Array.from(
        { length: 40 },
        (_, index) => `export const v${index} = ${changed && index === 0 ? 2 : 1};`,
      ).join("\n");
    await f.write("src/flag.ts", `${values(false)}\n`);
    await f.commit("add the flag document", "2023-01-02T00:00:00Z");
    await f.write("src/flag.ts", `${values(true)}\n`);
    await f.commit("change the flag");
    await f.queueSuspicion("docs/specs/flag.md", "src/flag.ts", null, 0);
    await f.plan(plan);
    return f;
  }

  async function candidateCalls(f: FreshnessFixture) {
    return (await f.providerCalls()).filter((call) => call.task === "document_freshness_candidate");
  }

  async function bundleOf(f: FreshnessFixture, bundleHash: string) {
    const bytes = await f.storage.artifacts.get(`lervo-cas://sha256/${bundleHash.slice(7)}`);
    return JSON.parse(new TextDecoder().decode(bytes)) as FreshnessEvidenceBundleV1;
  }

  it(
    "judges a large document whose finding names no line over pages of its sections",
    { timeout: 120_000 },
    async () => {
      const f = await largeDocumentFinding({
        "docs/specs/flag.md": { operation: "no_change_needed", hunks: [] },
      });
      await f.cycle();
      await f.cycle(minutesAhead(60));

      const calls = await candidateCalls(f);
      expect(calls.length).toBeGreaterThanOrEqual(2);
      expect(calls.map((call) => call.page)).toEqual(
        calls.map((_, index) => ({ number: index + 1, count: calls.length })),
      );
      // Each page carries the changed path and some sections; together they carry every line.
      for (const call of calls) expect(call.paths).toEqual(["src/flag.ts"]);
      expect(calls.flatMap((call) => body({ document: { sections: call.sections! } }))).toEqual(
        Array.from({ length: document.split("\n").length - 1 }, (_, i) => i + 2),
      );
      expect(Object.values((await readFreshnessCycleState(f.root)).evidenceRecovery ?? {})).toEqual(
        [],
      );
      const [candidate] = await listFreshnessCandidates(f.root);
      expect(candidate).toMatchObject({
        operation: "no_change_needed",
        state: "verified",
        requestPages: calls.length,
      });
      // The independent review reads the same pages and is told it reads one.
      const reviews = (await f.providerCalls()).filter(
        (call) => call.task === "document_freshness_assessment_review",
      );
      expect(reviews.map((call) => call.sections)).toEqual(calls.map((call) => call.sections));
      for (const review of reviews)
        expect(review.systemPrompt).toContain("some sections of the document");
      // The candidate names the whole document, unwindowed and over the bound.
      const bundle = await bundleOf(f, candidate!.bundleHash);
      expect(bundle.document.text).toBe(document);
      expect(bundle.page).toBeUndefined();
      expect(freshnessGenerationRequestBytes(bundle)).toBeGreaterThan(
        freshnessRequestBytesBound(30_000),
      );
    },
  );

  it("builds an edit from the section page that proposed it", { timeout: 120_000 }, async () => {
    const f = await largeDocumentFinding({
      "docs/specs/flag.md": {
        operation: "edit",
        hunks: [
          {
            before: "The flag equals 1.",
            after: "The flag equals 2.",
            evidencePaths: ["src/flag.ts"],
          },
        ],
      },
    });
    await f.cycle();

    const calls = await candidateCalls(f);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.page).toMatchObject({ number: 1 });
    expect(calls[0]!.page!.count).toBeGreaterThanOrEqual(2);
    const [candidate] = await listFreshnessCandidates(f.root);
    expect(candidate).toMatchObject({ operation: "edit" });
    expect(candidate!.requestPages).toBeUndefined();
    // The candidate names the page it was answered from: the title and the first sections, with
    // the line the hunk replaces at its own line number.
    const bundle = await bundleOf(f, candidate!.bundleHash);
    expect(bundle.page).toEqual(calls[0]!.page);
    expect(bundle.document.sections![0]).toMatchObject({ startLine: 1 });
    expect(bundle.document.text.split("\n")[2]).toBe("The flag equals 1.");
    expect(bundle.document.text.endsWith("[lines omitted]")).toBe(true);
    expect(candidate!.hunks.map((hunk) => hunk.replacement)).toEqual(["The flag equals 2."]);
  });
});
