import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openSqliteDatabase } from "@lervo/sqlite-connection";

import { buildRelationWeb, type RelationWeb } from "../src/relation-web.js";
import type { DocumentLifecycleEntry } from "../src/document-lifecycle-model.js";
import {
  readRelationWebBuildBase,
  readRelationWebLifecycle,
  readRelationWebRevision,
  readRelationWebStore,
  writeRelationWebStore,
} from "../src/relation-web-store.js";

function sample(revision: string): RelationWeb {
  return buildRelationWeb({
    documents: [
      {
        path: "docs/decisions/0002-next.md",
        content:
          "# ADR-0002: Next\n\nStatus: `accepted`\nSupersedes in part: ADR-0001 (old part)\n\nRun `lervo knowledge query` on `packages/core/src/a.ts`.\n",
        role: "canonical_documents",
      },
      {
        path: "docs/decisions/0001-old.md",
        content: "# ADR-0001: Old\n",
        role: "canonical_documents",
      },
    ],
    trackedFiles: [
      "packages/core/src/a.ts",
      "docs/decisions/0001-old.md",
      "docs/decisions/0002-next.md",
    ],
    packages: [{ name: "@lervo/core", directory: "packages/core" }],
    commands: ["lervo knowledge query"],
    lineage: [{ kind: "retired", from: "docs/gone.md", record: "lineage.yaml" }],
    archiveScopes: [],
    observedRevision: revision,
  }).web;
}

function comparable(web: RelationWeb) {
  return {
    ...web,
    documents: [...web.documents.values()],
    inbound: [...web.inbound.entries()],
  };
}

describe("relation web store", () => {
  let directory: string;
  let path: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "lervo-relation-web-"));
    path = join(directory, "relation-web.sqlite");
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("round-trips the web privately", async () => {
    expect(readRelationWebStore(path)).toBeNull();
    const web = sample("rev1");
    writeRelationWebStore(path, web, "2026-11-02T00:00:00.000Z", "keep");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(comparable(readRelationWebStore(path)!)).toEqual(comparable(web));
  });

  it("gives a build the documents and commands without the indexes, and the revision alone", async () => {
    expect(readRelationWebBuildBase(path)).toBeNull();
    expect(readRelationWebRevision(path)).toBeNull();
    const web = sample("rev1");
    writeRelationWebStore(path, web, "2026-11-02T00:00:00.000Z", "keep");
    const base = readRelationWebBuildBase(path)!;
    expect(Object.keys(base).sort()).toEqual(["commands", "documents"]);
    expect([...base.documents]).toEqual([...web.documents]);
    expect(base.commands).toEqual(["lervo knowledge query"]);
    expect(readRelationWebRevision(path)).toBe("rev1");

    await writeFile(path, "not a database");
    expect(readRelationWebBuildBase(path)).toBeNull();
    expect(readRelationWebRevision(path)).toBeNull();
  });

  it("adds an index a store written before it lacks on the next write, and reads the store meanwhile", () => {
    const indexes = () => {
      const database = openSqliteDatabase(path, { busyTimeoutMs: 0, readOnly: true });
      try {
        return database
          .prepare("SELECT name FROM sqlite_master WHERE name = 'edges_by_origin'")
          .all();
      } finally {
        database.close();
      }
    };
    writeRelationWebStore(path, sample("rev1"), "2026-11-02T00:00:00.000Z", "keep");
    const database = openSqliteDatabase(path, { busyTimeoutMs: 0 });
    database.exec("DROP INDEX edges_by_origin");
    database.close();
    expect(indexes()).toEqual([]);
    expect(comparable(readRelationWebStore(path)!)).toEqual(comparable(sample("rev1")));
    writeRelationWebStore(path, sample("rev2"), "2026-11-02T00:00:00.000Z", "keep");
    expect(indexes()).toHaveLength(1);
  });

  it("stores lifecycle rows with the web and keeps those of documents that still exist", () => {
    const entry = (path: string): DocumentLifecycleEntry => ({
      path,
      state: "suspect",
      reasons: [
        {
          reason: "path_removed",
          target: "path:src/old.ts",
          edgeKind: "names_path",
          line: 3,
          strength: "strong",
          resolution: "provider",
        },
      ],
      assessedRevision: "a".repeat(40),
      verifiedRevision: null,
      supersededParts: [],
    });
    const web = sample("rev1");
    const paths = [...web.documents.keys()];
    writeRelationWebStore(path, web, "2026-11-02T00:00:00.000Z", [
      entry(paths[0]!),
      entry("docs/gone.md"),
    ]);
    expect(readRelationWebLifecycle(path).map((item) => item.path)).toEqual(
      [paths[0]!, "docs/gone.md"].sort(),
    );
    expect(readRelationWebLifecycle(path)[0]!.reasons[0]!.resolution).toBe("provider");
    // A refresh without a lifecycle keeps the rows of documents that still exist.
    writeRelationWebStore(path, sample("rev2"), "2026-11-02T00:01:00.000Z", "keep");
    expect(readRelationWebLifecycle(path).map((item) => item.path)).toEqual([paths[0]!]);
    writeRelationWebStore(path, sample("rev3"), "2026-11-02T00:02:00.000Z", []);
    expect(readRelationWebLifecycle(path)).toEqual([]);
  });

  /** Counts every row a write adds to or takes from the web's tables, by table. */
  function countWrites(): () => Record<string, number> {
    const database = openSqliteDatabase(path, { busyTimeoutMs: 0 });
    database.exec("CREATE TABLE writes(name TEXT NOT NULL)");
    for (const table of [
      "documents",
      "edges",
      "tracked_files",
      "packages",
      "commands",
      "lineage",
      "lifecycle",
    ])
      for (const action of ["INSERT", "DELETE"])
        database.exec(
          `CREATE TRIGGER ${table}_${action} AFTER ${action} ON ${table} BEGIN INSERT INTO writes VALUES ('${table}'); END`,
        );
    database.close();
    return () => {
      const counted = openSqliteDatabase(path, { busyTimeoutMs: 0 });
      try {
        const rows = counted
          .prepare("SELECT name, count(*) AS n FROM writes GROUP BY name")
          .all() as { name: string; n: number }[];
        counted.exec("DELETE FROM writes");
        return Object.fromEntries(rows.map(({ name, n }) => [name, n]));
      } finally {
        counted.close();
      }
    };
  }

  const older = "docs/decisions/0001-old.md";
  const next = "docs/decisions/0002-next.md";
  /** `sample` with some of its inputs replaced, built on `earlier` as a refresh builds it. */
  function changed(
    revision: string,
    earlier: RelationWeb,
    contents: Record<string, string>,
    roles: Record<string, string> = {},
  ): RelationWeb {
    return buildRelationWeb(
      {
        documents: Object.entries(contents).map(([path, content]) => ({
          path,
          content,
          role: roles[path] ?? "canonical_documents",
        })),
        trackedFiles: ["packages/core/src/a.ts", ...Object.keys(contents)],
        packages: [{ name: "@lervo/core", directory: "packages/core" }],
        commands: ["lervo knowledge query"],
        lineage: [{ kind: "retired", from: "docs/gone.md", record: "lineage.yaml" }],
        archiveScopes: [],
        observedRevision: revision,
      },
      earlier.documents,
    ).web;
  }
  const oldText = "# ADR-0001: Old\n";
  const nextText =
    "# ADR-0002: Next\n\nStatus: `accepted`\n\nSee [old](0001-old.md) and `packages/core/src/a.ts`.\n";

  it("writes no row of a web that did not change, and only the changed document's rows otherwise", () => {
    const first = changed("rev1", sample("rev0"), { [older]: oldText, [next]: nextText });
    writeRelationWebStore(path, first, "2026-11-02T00:00:00.000Z", "keep");
    const writes = countWrites();
    const same = changed("rev2", first, { [older]: oldText, [next]: nextText });
    writeRelationWebStore(path, same, "2026-11-02T00:01:00.000Z", "keep");
    expect(writes()).toEqual({});
    expect(readRelationWebStore(path)!.observedRevision).toBe("rev2");

    // The document had no edge and gets one: its row goes and comes back, and the edge is new.
    const edited = changed("rev3", same, {
      [older]: `${oldText}\nSee [next](0002-next.md).\n`,
      [next]: nextText,
    });
    writeRelationWebStore(path, edited, "2026-11-02T00:02:00.000Z", "keep");
    expect(writes()).toEqual({ documents: 2, edges: 1 });
    expect(comparable(readRelationWebStore(path)!)).toEqual(comparable(edited));

    // A role changes no edge.
    const contents = { [older]: `${oldText}\nSee [next](0002-next.md).\n`, [next]: nextText };
    const moved = changed("rev3", edited, contents, { [next]: "supporting_documents" });
    writeRelationWebStore(path, moved, "2026-11-02T00:03:00.000Z", "keep");
    expect(writes()).toEqual({ documents: 2 });
    expect(comparable(readRelationWebStore(path)!)).toEqual(comparable(moved));
  });

  it("holds the same web after documents come, go, and change as a store written at once", () => {
    const states: Record<string, string>[] = [
      { [older]: oldText, [next]: nextText },
      { [next]: nextText },
      {
        [next]: `${nextText}\nAlso \`docs/new.md\`.\n`,
        "docs/new.md": "See [next](decisions/0002-next.md).\n",
      },
      { [older]: oldText, "docs/new.md": "Nothing.\n" },
      {},
    ];
    let web = sample("rev0");
    writeRelationWebStore(path, web, "2026-11-02T00:00:00.000Z", "keep");
    for (const [index, contents] of states.entries()) {
      web = changed(`rev${index + 1}`, web, contents);
      writeRelationWebStore(path, web, "2026-11-02T00:00:00.000Z", "keep");
      const whole = join(directory, `whole-${index}.sqlite`);
      writeRelationWebStore(whole, web, "2026-11-02T00:00:00.000Z", "keep");
      expect(comparable(readRelationWebStore(path)!)).toEqual(comparable(web));
      expect(comparable(readRelationWebStore(path)!)).toEqual(
        comparable(readRelationWebStore(whole)!),
      );
    }
  });

  it("removes the edges of a document that is gone", () => {
    const both = changed("rev1", sample("rev0"), { [older]: oldText, [next]: nextText });
    writeRelationWebStore(path, both, "2026-11-02T00:00:00.000Z", "keep");
    const declared = both.documents.get(next)!.edges.length;
    expect(declared).toBe(2);
    const writes = countWrites();
    const without = changed("rev2", both, { [older]: oldText });
    writeRelationWebStore(path, without, "2026-11-02T00:01:00.000Z", "keep");
    expect(writes()).toEqual({ documents: 1, edges: declared, tracked_files: 1 });

    // The document returns with the edges it declares now, and none of its earlier ones.
    const back = changed("rev3", without, { [older]: oldText, [next]: nextText });
    writeRelationWebStore(path, back, "2026-11-02T00:02:00.000Z", "keep");
    expect(comparable(readRelationWebStore(path)!)).toEqual(comparable(back));
  });

  it("writes the edges of the same text again when it was extracted at another revision", () => {
    const contents = { [older]: oldText, [next]: nextText };
    writeRelationWebStore(
      path,
      changed("rev1", sample("rev0"), contents),
      "2026-11-02T00:00:00.000Z",
      "keep",
    );
    // Built on no earlier web, so each document is extracted again at the new revision.
    const again = changed("rev2", changed("rev2", sample("rev0"), {}), contents);
    writeRelationWebStore(path, again, "2026-11-02T00:01:00.000Z", "keep");
    expect(comparable(readRelationWebStore(path)!)).toEqual(comparable(again));
  });

  it("replaces the packages, commands, and lineage that changed", () => {
    const before = sample("rev1");
    writeRelationWebStore(path, before, "2026-11-02T00:00:00.000Z", "keep");
    const after = buildRelationWeb(
      {
        documents: [],
        trackedFiles: [],
        packages: [{ name: "@lervo/core", directory: "packages/kernel" }],
        commands: ["lervo knowledge lint", "lervo knowledge query"],
        lineage: [{ kind: "moved_to", from: "docs/gone.md", to: "docs/new.md", record: "l.yaml" }],
        archiveScopes: [],
        observedRevision: "rev2",
      },
      before.documents,
    ).web;
    writeRelationWebStore(path, after, "2026-11-02T00:01:00.000Z", "keep");
    expect(comparable(readRelationWebStore(path)!)).toEqual(comparable(after));
  });

  it("replaces what another writer stored since the web was built", () => {
    const base = changed("rev1", sample("rev0"), { [older]: oldText, [next]: nextText });
    writeRelationWebStore(path, base, "2026-11-02T00:00:00.000Z", "keep");
    const mine = changed("rev2", base, { [older]: oldText, [next]: nextText });
    const theirs = changed("rev3", base, { [older]: oldText, [next]: "# ADR-0002: Theirs\n" });
    writeRelationWebStore(path, theirs, "2026-11-02T00:01:00.000Z", "keep");
    writeRelationWebStore(path, mine, "2026-11-02T00:02:00.000Z", "keep");
    expect(comparable(readRelationWebStore(path)!)).toEqual(comparable(mine));
  });

  it("keeps the previous web when a write fails", () => {
    writeRelationWebStore(path, sample("rev1"), "2026-11-02T00:00:00.000Z", "keep");
    const broken = sample("rev2");
    const document = broken.documents.get("docs/decisions/0001-old.md")!;
    (document as { contentHash: string | null }).contentHash = null;
    expect(() => writeRelationWebStore(path, broken, "2026-11-02T00:01:00.000Z", "keep")).toThrow();
    expect(comparable(readRelationWebStore(path)!)).toEqual(comparable(sample("rev1")));
  });

  it("discards a corrupt or differently versioned store and rebuilds it", async () => {
    await writeFile(path, "not a database");
    expect(readRelationWebStore(path)).toBeNull();
    writeRelationWebStore(path, sample("rev1"), "2026-11-02T00:00:00.000Z", "keep");
    expect(readRelationWebStore(path)!.observedRevision).toBe("rev1");

    const database = openSqliteDatabase(path, { busyTimeoutMs: 0 });
    database.exec("PRAGMA user_version = 99");
    database.close();
    expect(readRelationWebStore(path)).toBeNull();
    writeRelationWebStore(path, sample("rev2"), "2026-11-02T00:00:00.000Z", "keep");
    expect(readRelationWebStore(path)!.observedRevision).toBe("rev2");
  });
});
