import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { FreshnessEvidenceBundleV1 } from "../src/freshness-evidence-bundle.js";
import { freshnessDocumentWindow } from "../src/freshness-document-window.js";
import { freshnessGenerationRequestBytes } from "../src/freshness-generation.js";
import { freshnessRequestBytesBound } from "../src/freshness-request-bound.js";
import { listFreshnessCandidates } from "../src/freshness-state-store.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";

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

describe("freshness request bound", () => {
  async function largeDocument(f: FreshnessFixture) {
    // Line 3 is the line `queueSuspicion` names.
    const document = `# Flag\n\nThe flag lives in \`src/flag.ts\` and equals 1.\n\n${filler(400)}`;
    expect(Buffer.byteLength(document)).toBeGreaterThan(50_000);
    await f.write("docs/specs/flag.md", document);
    const values = (value: number) =>
      Array.from({ length: 330 }, (_, index) => `export const v${index} = ${value};`).join("\n");
    await f.write("src/flag.ts", `${values(1)}\n`);
    await f.commit("add the flag document", "2023-01-02T00:00:00Z");
    await f.write("src/flag.ts", `${values(2)}\n`);
    await f.commit("change the flag");
    await f.queueSuspicion("docs/specs/flag.md", "src/flag.ts");
  }

  async function bundleOf(f: FreshnessFixture, bundleHash: string) {
    const bytes = await f.storage.artifacts.get(`lervo-cas://sha256/${bundleHash.slice(7)}`);
    return JSON.parse(new TextDecoder().decode(bytes)) as FreshnessEvidenceBundleV1;
  }

  it(
    "windows a large document and shrinks a large diff until the request fits the budget",
    { timeout: 120_000 },
    async () => {
      const f = await freshnessFixture();
      fixtures.push(f);
      await largeDocument(f);
      await f.plan({
        "docs/specs/flag.md": {
          operation: "edit",
          hunks: [{ before: "equals 1.", after: "equals 2.", evidencePaths: ["src/flag.ts"] }],
        },
      });
      await f.cycle();

      expect(
        (await f.providerCalls()).filter((call) => call.task === "document_freshness_candidate"),
      ).toEqual([expect.objectContaining({ document: "docs/specs/flag.md" })]);
      const [candidate] = await listFreshnessCandidates(f.root);
      expect(candidate).toBeDefined();
      expect(candidate!.rejection?.reasonCode).not.toBe("freshness_budget_exhausted");
      expect(candidate!.hunks).toHaveLength(1);
      const bundle = await bundleOf(f, candidate!.bundleHash);
      // The default budget of 30,000 tokens bounds the request at 20,000 bytes.
      expect(freshnessGenerationRequestBytes(bundle)).toBeLessThanOrEqual(
        freshnessRequestBytesBound(30_000),
      );
      // The title's own section holds line 3, so the window is that section alone.
      expect(bundle.document.sections).toEqual([{ startLine: 1, endLine: 4 }]);
      expect(bundle.document.text).toContain("equals 1.");
      expect(bundle.document.text).not.toContain("Section 399");
      // The 15 KiB diff fits the evidence ceiling alone but not the request; excerpts replace it.
      expect(bundle.changedPaths).toEqual([
        expect.objectContaining({ path: "src/flag.ts", diff: null }),
      ]);
      expect(bundle.changedPaths[0]!.excerpts.length).toBeGreaterThan(0);
      expect(bundle.evidenceTruncated).toBe(true);
      expect(bundle.dependencyWitness).toBeDefined();
    },
  );

  it(
    "rejects a request over the budget before the call, without spending tokens",
    { timeout: 120_000 },
    async () => {
      const f = await freshnessFixture();
      fixtures.push(f);
      // The fixture writes the policy as one JSON line, which YAML reads as a flow mapping.
      const policyPath = resolve(f.root, ".lervo/knowledge/policy.yaml");
      const policy = JSON.parse(await readFile(policyPath, "utf8")) as Record<string, unknown>;
      await writeFile(
        policyPath,
        JSON.stringify({ ...policy, documentFreshness: { maximumTokensPerCandidate: 1_000 } }),
      );
      await largeDocument(f);
      await f.cycle();

      expect(
        (await f.providerCalls()).filter((call) => call.task === "document_freshness_candidate"),
      ).toEqual([]);
      const [candidate] = await listFreshnessCandidates(f.root);
      expect(candidate).toMatchObject({
        documentPath: "docs/specs/flag.md",
        state: "rejected",
        tokensObserved: 0,
        rejection: { reasonCode: "freshness_budget_exhausted", rejectorKind: "budget" },
      });
    },
  );
});
