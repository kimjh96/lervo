import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  CITED_DOCUMENT_MAXIMUM_BYTES,
  CITED_SECTIONS_MAXIMUM_BYTES,
  citedSectionsGroundingRequest,
  citedSectionText,
  parseCitedSections,
  readCitedSections,
} from "../src/cited-document-section.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const DOCUMENT = [
  "# Code convention",
  "",
  "Intro.",
  "",
  "## Modules",
  "",
  "Keep one responsibility per module.",
  "",
  "### Split signals",
  "",
  "Split at two responsibilities.",
  "",
  "## Tests",
  "",
  "### Split signals",
  "",
  "Split a test file at two subjects.",
  "",
].join("\n");

describe("cited canonical document sections (ADR-0809)", () => {
  it("takes a section from its heading to the next heading of its level or above", () => {
    expect(citedSectionText(DOCUMENT, "Modules")).toBe(
      "## Modules\n\nKeep one responsibility per module.\n\n### Split signals\n\nSplit at two responsibilities.",
    );
  });

  it("finds a repeated heading only by the headings above it", () => {
    expect(citedSectionText(DOCUMENT, "Split signals")).toBeNull();
    expect(citedSectionText(DOCUMENT, "Tests > Split signals")).toBe(
      "### Split signals\n\nSplit a test file at two subjects.",
    );
    expect(citedSectionText(DOCUMENT, "Code convention > Modules > Split signals")).toBe(
      "### Split signals\n\nSplit at two responsibilities.",
    );
    expect(citedSectionText(DOCUMENT, "Naming")).toBeNull();
  });

  it("accepts one to eight {path, heading} entries and nothing else", () => {
    expect(parseCitedSections(undefined)).toEqual([]);
    expect(parseCitedSections([{ path: "docs/a.md", heading: " Modules " }])).toEqual([
      { path: "docs/a.md", heading: "Modules" },
    ]);
    expect(() => parseCitedSections([])).toThrow();
    expect(() => parseCitedSections([{ path: "docs/a.md" }])).toThrow();
    expect(() => parseCitedSections([{ path: "docs/a.md", heading: "A", text: "x" }])).toThrow();
    expect(() =>
      parseCitedSections(Array.from({ length: 9 }, () => ({ path: "docs/a.md", heading: "A" }))),
    ).toThrow();
  });

  it("reads sections from the repository and refuses what it cannot cite", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-cited-section-"));
    roots.push(root);
    await mkdir(resolve(root, "docs"), { recursive: true });
    await writeFile(resolve(root, "docs/convention.md"), DOCUMENT);
    const read = await readCitedSections(root, [{ path: "docs/convention.md", heading: "Tests" }]);
    expect(read).toMatchObject({
      status: "read",
      sections: [{ path: "docs/convention.md", heading: "Tests" }],
    });
    if (read.status !== "read") return;
    expect(read.sections[0]!.contentHash).toMatch(/^sha256:[a-f0-9]{64}$/u);
    for (const [path, reasonId] of [
      ["../outside.md", "cited_section_invalid"],
      ["/etc/passwd.md", "cited_section_invalid"],
      [".lervo/state/x.md", "cited_section_invalid"],
      ["docs/convention.txt", "cited_section_invalid"],
      ["docs/missing.md", "cited_section_not_found"],
    ] as const)
      expect(await readCitedSections(root, [{ path, heading: "Tests" }])).toMatchObject({
        status: "refused",
        reasonId,
      });
    await writeFile(
      resolve(root, "docs/large.md"),
      `## Large\n\n${"x".repeat(CITED_SECTIONS_MAXIMUM_BYTES)}\n`,
    );
    expect(
      await readCitedSections(root, [{ path: "docs/large.md", heading: "Large" }]),
    ).toMatchObject({ status: "refused", reasonId: "cited_sections_too_large" });
  });

  it("judges where a link leads, not the path's words (Orin's review of 89a2a3372)", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-cited-section-"));
    const outside = await mkdtemp(resolve(tmpdir(), "lervo-cited-outside-"));
    roots.push(root, outside);
    await mkdir(resolve(root, "docs"), { recursive: true });
    await mkdir(resolve(root, ".lervo/state"), { recursive: true });
    await writeFile(resolve(outside, "secret.md"), DOCUMENT);
    await writeFile(resolve(root, ".lervo/state/private.md"), DOCUMENT);
    await writeFile(resolve(root, "docs/convention.md"), DOCUMENT);
    await symlink(resolve(outside, "secret.md"), resolve(root, "docs/shared.md"));
    await symlink(resolve(root, ".lervo/state"), resolve(root, "docs/state"));
    await symlink(resolve(root, "docs/convention.md"), resolve(root, "docs/alias.md"));
    await symlink(resolve(root, "docs"), resolve(root, "docs/folder.md"));
    for (const [path, reasonId] of [
      ["docs/shared.md", "cited_section_invalid"],
      ["docs/state/private.md", "cited_section_invalid"],
      ["docs/folder.md", "cited_section_invalid"],
    ] as const)
      expect(await readCitedSections(root, [{ path, heading: "Tests" }])).toMatchObject({
        status: "refused",
        reasonId,
      });
    // A link that stays inside the repository's documents reads as its target.
    expect(
      await readCitedSections(root, [{ path: "docs/alias.md", heading: "Tests" }]),
    ).toMatchObject({ status: "read", sections: [{ path: "docs/alias.md", heading: "Tests" }] });
  });

  it("refuses a document too large to read every cycle before reading it", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-cited-section-"));
    roots.push(root);
    await mkdir(resolve(root, "docs"), { recursive: true });
    await writeFile(
      resolve(root, "docs/huge.md"),
      `## Tests\n\nShort.\n\n## Rest\n\n${"x".repeat(CITED_DOCUMENT_MAXIMUM_BYTES)}\n`,
    );
    expect(
      await readCitedSections(root, [{ path: "docs/huge.md", heading: "Tests" }]),
    ).toMatchObject({ status: "refused", reasonId: "cited_sections_too_large" });
  });

  it("grounds the owner's words with each section they adopt", () => {
    expect(citedSectionsGroundingRequest("Follow it.", [])).toBe("Follow it.");
    const request = citedSectionsGroundingRequest("Follow the module rules.", [
      {
        path: "docs/convention.md",
        heading: "Modules",
        text: "## Modules\n\nKeep one responsibility per module.",
        contentHash: `sha256:${"a".repeat(64)}`,
      },
    ]);
    expect(request.startsWith("Follow the module rules.\n")).toBe(true);
    expect(request).toContain("[docs/convention.md — Modules]");
    expect(request).toContain("Keep one responsibility per module.");
  });
});
