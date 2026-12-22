import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openSqliteDatabase } from "@lervo/sqlite-connection";

import { documentFreshnessCommitSuspicions } from "../src/document-freshness-commit-gate.js";
import { defaultDocumentFreshnessPolicy } from "../src/document-freshness-contract.js";
import { documentFreshnessKind } from "../src/document-freshness-kind.js";
import { readRelationWebNeighborhood } from "../src/relation-web-neighborhood.js";
import { readRelationWebStore, writeRelationWebStore } from "../src/relation-web-store.js";
import { relationSuspectsFor } from "../src/relation-web-suspects.js";
import { buildRelationWeb, type RelationWeb } from "../src/relation-web.js";

const documents: Record<string, string> = {
  "README.md":
    "# Lervo\n\n[system](docs/architecture/system.md), [vision](docs/product/vision.md), [execution](docs/specifications/execution.md), [agents](AGENTS.md).\n",
  "AGENTS.md":
    "# Agents\n\n[readme](README.md), [system](docs/architecture/system.md), [roadmap](docs/roadmap/v0.md), [vision](docs/product/vision.md).\n",
  "docs/product/vision.md": "# Vision\n\nSee [the roadmap](../roadmap/v0.md).\n",
  "docs/specifications/execution.md":
    "# Execution\n\nFollows ADR-0688 and `@lervo/hub`; code is in `packages/core/src/`.\n",
  "docs/architecture/system.md":
    "# System\n\nThe Hub follows [ADR-0688](../decisions/0688-hub.md) and runs `packages/hub/src/server.ts`.\n",
  "docs/roadmap/v0.md":
    "# Roadmap\n\nShip `packages/core/src/a.ts`, `packages/hub/`, and `packages/hub/src/server.ts`.\n",
  "docs/unrelated.md": "# Unrelated\n\nNames `packages/other/src/index.ts`.\n",
  "docs/decisions/0688-hub.md": "# ADR-0688: Hub\n\nStatus: `accepted`\n",
  "docs/decisions/0690-later.md":
    "# ADR-0690: Later\n\nStatus: `accepted`\nAmends: ADR-0688\nSuperseded by: ADR-0691\n",
  "docs/decisions/0691-latest.md": "# ADR-0691: Latest\n\nStatus: `accepted`\n",
  "docs/decisions/0700-one.md": "# ADR-0700: One\n\nStatus: `accepted`\n",
  "docs/decisions/0700-two.md": "# ADR-0700: Two\n\nStatus: `accepted`\n",
  "docs/twins.md":
    "# Twins\n\nFollows ADR-0700 and [the first](decisions/0700-one.md) after `docs/old.md`.\n",
};
const code = [
  "packages/hub/src/server.ts",
  "packages/hub/package.json",
  "packages/core/src/a.ts",
  "packages/core/src/deep/b.ts",
  "packages/other/src/index.ts",
  "docs/old.md",
];

function suspicions(web: RelationWeb, staged: string[], deleted: string[]) {
  return documentFreshnessCommitSuspicions({
    web,
    stagedPaths: staged,
    exists: (path) => !deleted.includes(path),
    kindOf: (path) =>
      documentFreshnessKind({
        path,
        recordRoots: defaultDocumentFreshnessPolicy.recordRoots,
        historical: web.documents.get(path)?.historical ?? false,
        toolGenerated: false,
      }),
    summaryMinimumAreas: 4,
  });
}

describe("ADR-0716 relation web neighborhood", () => {
  let directory: string;
  let path: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "lervo-relation-neighborhood-"));
    path = join(directory, "relation-web.sqlite");
    const { web } = buildRelationWeb({
      documents: Object.entries(documents).map(([name, content]) => ({
        path: name,
        content,
        role: "canonical_documents",
      })),
      trackedFiles: [...Object.keys(documents), ...code],
      packages: [
        { name: "@lervo/hub", directory: "packages/hub" },
        { name: "@lervo/core", directory: "packages/core" },
      ],
      commands: [],
      lineage: [
        { kind: "moved_to", from: "docs/old.md", to: "docs/unrelated.md", record: "l.yaml" },
      ],
      archiveScopes: [],
      observedRevision: "a".repeat(40),
    });
    writeRelationWebStore(path, web, "2026-12-22T00:00:00.000Z", "keep");
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const neighborhood = (staged: string[], deleted: string[] = []) =>
    readRelationWebNeighborhood(path, {
      changedPaths: staged.filter((item) => !deleted.includes(item)),
      deletedPaths: deleted,
    })!;

  it.each<[string, string[], string[], string[]]>([
    [
      "a changed file",
      ["packages/hub/src/server.ts"],
      [],
      ["docs/architecture/system.md", "docs/roadmap/v0.md"],
    ],
    [
      "a new file below a named directory",
      ["packages/core/src/deep/new.ts"],
      [],
      ["docs/specifications/execution.md"],
    ],
    ["a changed summary", ["README.md"], [], ["AGENTS.md"]],
    ["a changed document nothing links", ["docs/unrelated.md"], [], []],
    [
      "a removed file that leaves its package",
      ["packages/hub/src/server.ts"],
      ["packages/hub/src/server.ts"],
      ["AGENTS.md", "README.md", "docs/architecture/system.md", "docs/roadmap/v0.md"],
    ],
    [
      "a removed package",
      ["packages/hub/src/server.ts", "packages/hub/package.json"],
      ["packages/hub/src/server.ts", "packages/hub/package.json"],
      [
        "AGENTS.md",
        "README.md",
        "docs/architecture/system.md",
        "docs/roadmap/v0.md",
        "docs/specifications/execution.md",
      ],
    ],
    [
      "a removed decision",
      ["docs/decisions/0688-hub.md"],
      ["docs/decisions/0688-hub.md"],
      ["AGENTS.md", "README.md", "docs/architecture/system.md"],
    ],
    [
      "a removed decision that shares its number",
      ["docs/decisions/0700-two.md"],
      ["docs/decisions/0700-two.md"],
      [],
    ],
    ["a moved path", ["docs/old.md"], ["docs/old.md"], ["docs/twins.md"]],
  ])("answers %s as the whole web does", (_name, staged, deleted, expected) => {
    const whole = suspicions(readRelationWebStore(path)!, staged, deleted);
    expect(whole.map((item) => item.documentPath)).toEqual(expected);
    expect(suspicions(neighborhood(staged, deleted), staged, deleted)).toEqual(whole);
  });

  it("reaches the same documents as the whole web for every change and removal", () => {
    const whole = readRelationWebStore(path)!;
    const reached = (web: RelationWeb, item: string, deleted: string[]) =>
      relationSuspectsFor(web, {
        changedPaths: deleted.length === 0 ? [item] : [],
        deletedPaths: deleted,
        previousExtractions: web.documents,
      }).suspects;
    for (const item of [...Object.keys(documents), ...code])
      for (const deleted of [[], [item]]) {
        expect(reached(neighborhood([item], deleted), item, deleted)).toEqual(
          reached(whole, item, deleted),
        );
        expect(suspicions(neighborhood([item], deleted), [item], deleted)).toEqual(
          suspicions(whole, [item], deleted),
        );
      }
  });

  it("reads no document a change does not reach", () => {
    const web = neighborhood(["packages/other/src/index.ts"]);
    expect([...web.documents.keys()]).toEqual(["docs/unrelated.md"]);
    expect(web.trackedFiles.size).toBe(0);
  });

  it("finds rows on an index, so its cost does not grow with the stored web", () => {
    const database = openSqliteDatabase(path, { busyTimeoutMs: 1_000, readOnly: true });
    try {
      for (const column of ["to_node", "from_node", "source_document"]) {
        const plan = database
          .prepare(
            `EXPLAIN QUERY PLAN SELECT * FROM edges WHERE ${column} IN (SELECT value FROM json_each('[]'))`,
          )
          .all()
          .map((row) => String((row as { detail: unknown }).detail));
        expect(plan.join("\n")).toContain("SEARCH edges USING");
      }
    } finally {
      database.close();
    }
  });

  it("answers null for a store it cannot read, never an empty web", () => {
    expect(
      readRelationWebNeighborhood(join(directory, "missing.sqlite"), {
        changedPaths: ["README.md"],
        deletedPaths: [],
      }),
    ).toBeNull();
  });
});
