// ADR-1100: a file the policy leaves out is evidence only when the document names it itself.
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  compileFoundFreshnessEvidence,
  defaultRepositoryKnowledgePolicy,
  serializeRepositoryKnowledgePolicy,
  type DocumentFreshnessFindingV1,
  type DocumentFreshnessPathChange,
} from "@lervo/repository-knowledge";

import { buildFreshnessEvidenceBundle } from "../src/freshness-evidence-bundle.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";

const DOCUMENT = "docs/specs/limits.md";
const fixtures: FreshnessFixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const LIMITS = Array.from({ length: 20 }, (_, i) => `export const part${i} = ${i};\n`).join("");

/** The bundle for a document that names `path`, whose policy leaves `private/` out. */
async function bundleAfter(
  path: string,
  before: Record<string, string>,
  after: Record<string, string | null>,
  change: Pick<DocumentFreshnessPathChange, "disposition" | "renamedTo">,
) {
  const f = await freshnessFixture();
  fixtures.push(f);
  await f.write(
    ".lervo/knowledge/policy.yaml",
    serializeRepositoryKnowledgePolicy({
      ...defaultRepositoryKnowledgePolicy,
      exclude: [...defaultRepositoryKnowledgePolicy.exclude, "private/**"],
    }),
  );
  await f.write(DOCUMENT, `# Limits\n\n\`${path}\` holds \`class Limits\`.\n`);
  for (const [file, text] of Object.entries(before)) await f.write(file, text);
  const verifiedRevision = await f.commit("before");
  for (const [file, text] of Object.entries(after))
    if (text === null) await rm(join(f.root, file));
    else await f.write(file, text);
  const currentRevision = await f.commit("after");
  const finding = {
    ...{ documentPath: DOCUMENT, verifiedRevision, currentRevision, reasons: [], suspicions: [] },
    ...{ supersededBy: null, references: [{ line: 3, target: path, symbol: "Limits" }] },
    connectedPathChanges: [{ path, beforeHash: null, afterHash: null, ...change }],
  } as unknown as DocumentFreshnessFindingV1;
  const content = Buffer.from(await f.read(DOCUMENT));
  const { bundle, evidence } = await buildFreshnessEvidenceBundle({
    ...{ repositoryRoot: f.root, finding, content },
  });
  return { bundle, sent: JSON.stringify([bundle, evidence]) };
}

describe("ADR-1100 the files Lervo searches for", () => {
  it("offers no replacement or related document that the policy leaves out", async () => {
    const { bundle, sent } = await bundleAfter(
      "src/limits.ts",
      { "src/limits.ts": "export class Limits {}\n" },
      {
        "src/limits.ts": null,
        "src/core/limits.ts": "export const other = 1;\n",
        "src/bounds.ts": "export class Limits {}\n",
        "private/acme/limits.ts": "export const customer = 1;\n",
        "private/acme/bounds.ts": "export class Limits {}\n",
        "private/acme/notes.md": "# Acme\n\nsrc/bounds.ts\n",
        "docs/specs/bounds.md": "# Bounds\n\nsrc/bounds.ts\n",
      },
      { disposition: "deleted", renamedTo: null },
    );
    // The document states the symbol the way a definition does, so the search finds it as well.
    expect(bundle.deletedPaths[0]!.replacements.map(({ path }) => path)).toEqual([
      DOCUMENT,
      "src/bounds.ts",
      "src/core/limits.ts",
    ]);
    expect(bundle.relatedDocuments.map(({ path }) => path)).toEqual(["docs/specs/bounds.md"]);
    expect(sent).not.toContain("private/");
  });

  it("offers a replacement whose path is not ASCII", async () => {
    const { bundle } = await bundleAfter(
      "src/limits.ts",
      { "src/limits.ts": "export class Limits {}\n" },
      {
        "src/limits.ts": null,
        "src/한도/limits.ts": "export const other = 1;\n",
        "src/한도/경계.ts": "export class Limits {}\n",
      },
      { disposition: "deleted", renamedTo: null },
    );
    expect(bundle.deletedPaths[0]!.replacements.map(({ path }) => path)).toEqual([
      DOCUMENT,
      "src/한도/경계.ts",
      "src/한도/limits.ts",
    ]);
  });

  it("tells a file that moved to where the policy leaves files out as gone", async () => {
    const { bundle, sent } = await bundleAfter(
      "src/limits.ts",
      { "src/limits.ts": LIMITS },
      { "src/limits.ts": null, "private/acme/limits.ts": LIMITS },
      { disposition: "renamed", renamedTo: "private/acme/limits.ts" },
    );
    expect(bundle.changedPaths).toEqual([]);
    expect(bundle.deletedPaths).toMatchObject([
      { path: "src/limits.ts", replacements: [{ path: DOCUMENT }] },
    ]);
    expect(bundle.coverage.status).toBe("ready");
    expect(sent).not.toContain("private/");
  });

  it("still shows the change of such a file that the document names itself", async () => {
    const { bundle } = await bundleAfter(
      "private/acme/limits.ts",
      { "private/acme/limits.ts": "export const limit = 1;\n" },
      { "private/acme/limits.ts": "export const limit = 2;\n" },
      { disposition: "modified", renamedTo: null },
    );
    expect(bundle.changedPaths[0]!.diff).toContain("+export const limit = 2;");
    expect(bundle.coverage.status).toBe("ready");
  });

  it("keeps the reviewed files of the repository's own .lervo folder", () => {
    const isFound = compileFoundFreshnessEvidence(defaultRepositoryKnowledgePolicy);
    expect(isFound(".lervo/knowledge/policy.yaml")).toBe(true);
    expect(isFound(".lervo/state/x.json")).toBe(false);
    expect(isFound("dist/limits.js")).toBe(false);
    expect(isFound("src/credentials.ts")).toBe(false);
  });
});
