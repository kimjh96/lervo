import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  confirmDocumentFreshnessSuspicion,
  listOpenDocumentFreshnessSuspicions,
} from "../src/document-freshness-confirmation.js";
import {
  connectionDocumentsOfWeb,
  documentFreshnessUnconnected,
  type ConnectionDocuments,
  type ConnectionEdge,
} from "../src/document-freshness-connection.js";
import { storedConnectionDocuments } from "../src/document-freshness-connection-store.js";
import { readStoredRelationWeb } from "../src/relation-web-store-schema.js";
import { writeRelationWebStore } from "../src/relation-web-store.js";
import { defaultDocumentFreshnessPolicy } from "../src/document-freshness-contract.js";
import { parseDocumentHeader } from "../src/document-header-grammar.js";
import {
  documentFreshnessPointerEdges,
  documentFreshnessPointerKey,
  type DocumentFreshnessSettlementObservation,
} from "../src/document-freshness-pointer-edges.js";
import {
  documentFreshnessPolicy,
  documentFreshnessPolicySectionValid,
} from "../src/document-freshness-policy.js";
import {
  openDocumentFreshnessSuspicions,
  queuedDocumentFreshnessSuspicions,
  type DocumentFreshnessSuspicionSetV1,
  type DocumentFreshnessSuspectDocument,
} from "../src/document-freshness-suspicion-queue.js";
import {
  readDocumentFreshnessSuspicionSets,
  readDocumentFreshnessSuspicionStore,
  updateDocumentFreshnessSuspicionSets,
} from "../src/document-freshness-suspicion-store.js";
import { documentUnconnectedIssue } from "../src/document-unconnected-lint.js";
import { buildRelationWeb } from "../src/relation-web.js";

const now = new Date("2026-12-04T12:00:00.000Z");

function document(
  documentPath: string,
  settlement: DocumentFreshnessSuspectDocument["settlement"],
  reason = "path_changed",
): DocumentFreshnessSuspectDocument {
  return {
    documentPath,
    summary: false,
    reasons: [{ reason: reason as "path_changed", target: "path:src/a.ts", line: 3, via: null }],
    settlement,
  };
}

function set(
  id: string,
  occurredAt: string,
  documents: DocumentFreshnessSuspectDocument[],
): DocumentFreshnessSuspicionSetV1 {
  return {
    schemaVersion: 1,
    suspicionSetId: `kfsus_${id.padStart(24, "0")}`,
    enforcementPoint: "turn_end",
    changeDigest: `sha256:${"a".repeat(64)}`,
    baseRevision: "b".repeat(40),
    headRevision: "c".repeat(40),
    workId: null,
    occurredAt,
    documents,
    truncatedCount: 0,
  };
}

const settled = (settlement: string, occurredAt: string) =>
  ({
    settlement,
    documentHash: null,
    occurredAt,
  }) as DocumentFreshnessSuspectDocument["settlement"];

describe("ADR-0716 suspicion queue", () => {
  it("queues resident suspicions at once and unresolved ones after the 24-hour grace", () => {
    const sets = [
      set("1", "2026-12-04T11:00:00.000Z", [
        document("docs/a.md", settled("queued", "2026-12-04T11:00:00.000Z")),
        document("docs/b.md", settled("unresolved", "2026-12-04T11:00:00.000Z")),
        document("docs/c.md", settled("unresolved", "2026-12-03T11:00:00.000Z")),
        document("docs/d.md", null),
        document("docs/e.md", settled("queued", "2026-12-04T11:00:00.000Z"), "target_amended"),
      ]),
    ];
    expect(
      queuedDocumentFreshnessSuspicions(sets, now).map((item) => item.document.documentPath),
    ).toEqual(["docs/a.md", "docs/c.md"]);
  });

  it("queues a turn end's entry no second Stop settled once its grace passes, before the older ones", () => {
    const older = set("41", "2026-12-01T00:00:00.000Z", [
      document("docs/a.md", settled("queued", "2026-12-01T00:00:00.000Z")),
    ]);
    const abandoned = set("42", "2026-12-03T11:00:00.000Z", [document("docs/a.md", null)]);
    expect(
      queuedDocumentFreshnessSuspicions([older, abandoned], now).map((item) => item.suspicionSetId),
    ).toEqual([abandoned.suspicionSetId, older.suspicionSetId]);
    const open = set("43", "2026-12-04T11:00:00.000Z", [document("docs/a.md", null)]);
    expect(queuedDocumentFreshnessSuspicions([older, open], now)).toEqual([]);
  });

  it("reads every one that waits, newest first, up to the entry that settles the document", () => {
    const at = (day: number) => `2026-12-0${day}T00:00:00.000Z`;
    const queued = (id: string, day: number) =>
      set(id, at(day), [document("docs/a.md", settled("queued", at(day)))]);
    const settling = set("52", at(2), [document("docs/a.md", settled("updated", at(2)))]);
    const beside = queued("53", 2);
    const sets = [queued("51", 1), settling, beside, queued("54", 3), queued("55", 4)];
    expect(
      queuedDocumentFreshnessSuspicions(sets, now).map((item) =>
        Number(item.suspicionSetId.slice(-2)),
      ),
    ).toEqual([55, 54, 53]);
  });

  it("lets the newest set naming a document decide it", () => {
    const sets = [
      set("1", "2026-12-01T00:00:00.000Z", [
        document("docs/a.md", settled("queued", "2026-12-01T00:00:00.000Z")),
        document("docs/b.md", settled("queued", "2026-12-01T00:00:00.000Z")),
      ]),
      set("2", "2026-12-04T11:00:00.000Z", [
        document("docs/a.md", settled("confirmed", "2026-12-04T11:00:00.000Z")),
        document("docs/b.md", null),
      ]),
    ];
    expect(queuedDocumentFreshnessSuspicions(sets, now)).toEqual([]);
  });

  it("never hides an entry behind the set the same turn end left in another checkout", () => {
    const ended = "2026-12-01T00:00:00.000Z";
    const path = "docs/specs/a.md";
    const updated = set("1", ended, [document(path, settled("updated", ended))]);
    const left = set("2", ended, [document(path, settled("unresolved", ended))]);
    for (const sets of [
      [updated, left],
      [left, updated],
    ]) {
      expect(queuedDocumentFreshnessSuspicions(sets, now)).toMatchObject([
        { suspicionSetId: left.suspicionSetId },
      ]);
      expect(openDocumentFreshnessSuspicions(sets)).toMatchObject([
        { suspicionSetId: left.suspicionSetId },
      ]);
    }
  });

  it("stores sets in one bounded file and drops settled sets after retention", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-suspicions-"));
    directories.push(root);
    expect(await readDocumentFreshnessSuspicionSets(root)).toEqual([]);
    const open = set("1", "2026-10-01T00:00:00.000Z", [document("docs/a.md", null)]);
    const old = set("2", "2026-10-01T00:00:00.000Z", [
      document("docs/b.md", settled("updated", "2026-10-01T00:00:00.000Z")),
    ]);
    const recent = set("3", "2026-12-04T00:00:00.000Z", [
      document("docs/c.md", settled("confirmed", "2026-12-04T00:00:00.000Z")),
    ]);
    await updateDocumentFreshnessSuspicionSets(root, now, () => [open, old, recent]);
    expect(
      (await readDocumentFreshnessSuspicionSets(root)).map((item) => item.suspicionSetId),
    ).toEqual([recent.suspicionSetId, open.suspicionSetId]);
  });

  it("lets an older actionable suspicion through a newer informational one (25 hours later)", () => {
    const sets = [
      set("1", "2026-12-03T10:00:00.000Z", [
        document("docs/a.md", settled("unresolved", "2026-12-03T10:00:00.000Z"), "path_removed"),
      ]),
      set("2", "2026-12-04T11:00:00.000Z", [
        document("docs/a.md", settled("unresolved", "2026-12-04T11:00:00.000Z"), "target_amended"),
      ]),
    ];
    const queued = queuedDocumentFreshnessSuspicions(sets, new Date("2026-12-04T11:00:00.000Z"));
    expect(queued.map((item) => [item.document.documentPath, item.suspicionSetId])).toEqual([
      ["docs/a.md", sets[0]!.suspicionSetId],
    ]);
    expect(queued[0]!.document.reasons[0]!.reason).toBe("path_removed");
  });

  it("keeps two overlapping writers' sets", async () => {
    const root = await mkdtemp(join(tmpdir(), "lervo-suspicions-"));
    directories.push(root);
    const first = set("31", "2026-12-04T00:00:01.000Z", [document("docs/a.md", null)]);
    const second = set("32", "2026-12-04T00:00:02.000Z", [document("docs/b.md", null)]);
    // The second writer starts while the first holds the lock, and the first keeps it until the
    // second has tried to take it. The lock reads the clock right before each attempt and after
    // each refusal, so a clock read while the first holds is the second's attempt. The clock stands
    // still, so the second's wait never runs out however slow the runner is (pli_95f37d1e).
    let holding = false;
    let contended = false;
    let secondDone = false;
    let secondWriter: Promise<unknown> | null = null;
    const standing = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => {
      if (holding) contended = true;
      return standing;
    });
    try {
      await updateDocumentFreshnessSuspicionSets(root, now, async (sets) => {
        holding = true;
        secondWriter = updateDocumentFreshnessSuspicionSets(root, now, (stored) => [
          ...stored,
          second,
        ]).finally(() => {
          secondDone = true;
        });
        while (!contended && !secondDone) await new Promise((done) => setTimeout(done, 5));
        holding = false;
        return [...sets, first];
      });
      await secondWriter;
    } finally {
      clock.mockRestore();
    }
    expect(contended).toBe(true);
    expect(
      (await readDocumentFreshnessSuspicionSets(root)).map((item) => item.suspicionSetId).sort(),
    ).toEqual([first.suspicionSetId, second.suspicionSetId]);
  });
});

describe("ADR-0716 suspicion sets that cannot be read", () => {
  const store = async (content?: string) => {
    const root = await mkdtemp(join(tmpdir(), "lervo-suspicions-"));
    directories.push(root);
    const path = join(root, ".lervo/state/knowledge/freshness-suspicions/sets.json");
    await mkdir(dirname(path), { recursive: true });
    if (content !== undefined) await writeFile(path, content);
    return { root, path };
  };
  const first = set("1", "2026-12-04T01:00:00.000Z", [document("docs/a.md", null)]);
  const add = (root: string) =>
    updateDocumentFreshnessSuspicionSets(root, now, (sets) => [...sets, first]);

  it("reads no drop only from a store that does not exist yet", async () => {
    const { root } = await store();
    expect(await readDocumentFreshnessSuspicionStore(root)).toEqual({
      sets: [],
      unreadable: null,
      droppedSetCount: 0,
      droppedOpenSuspicionCount: 0,
      lastDroppedAt: null,
    });
    expect(await listOpenDocumentFreshnessSuspicions(root)).toEqual([]);
  });

  it.each([
    ["cut short", '{"schemaVersion":1,"sets":['],
    ["holding no list", '{"schemaVersion":1,"sets":{}}'],
    ["of another version", '{"schemaVersion":2,"sets":[]}'],
    ["holding null", "null"],
    ["past the size bound", " ".repeat(8 * 1024 * 1024 + 1)],
  ])("keeps a store %s beside the new one, whose drops stay unknown", async (_, damaged) => {
    const { root, path } = await store(damaged);
    expect(await readDocumentFreshnessSuspicionStore(root)).toMatchObject({
      sets: [],
      unreadable: "content_invalid",
      droppedSetCount: null,
    });
    expect(await listOpenDocumentFreshnessSuspicions(root)).toBeNull();
    await add(root);
    await updateDocumentFreshnessSuspicionSets(root, now, (sets) => sets);
    expect(await readDocumentFreshnessSuspicionStore(root)).toMatchObject({
      sets: [first],
      unreadable: null,
      droppedSetCount: null,
    });
    const kept = (await readdir(dirname(path))).filter((name) => name.includes(".damaged-"));
    expect(kept).toHaveLength(1);
    expect((await readFile(join(dirname(path), kept[0]!), "utf8")) === damaged).toBe(true);
  });

  it("replaces a damaged store on the retry after a write that failed once it was kept", async () => {
    const { root, path } = await store("null");
    const kept = async () =>
      (await readdir(dirname(path))).filter((name) => name.includes(".damaged-"));
    const tooLarge = { ...first, workId: "w".repeat(8 * 1024 * 1024) };
    await expect(
      updateDocumentFreshnessSuspicionSets(root, now, () => [tooLarge]),
    ).rejects.toMatchObject({ code: "freshness_suspicion_capacity" });
    expect(await kept()).toHaveLength(1);
    expect(await readFile(path, "utf8")).toBe("null");
    await add(root);
    expect(await readDocumentFreshnessSuspicionStore(root)).toMatchObject({
      sets: [first],
      droppedSetCount: null,
    });
    expect(await kept()).toHaveLength(1);
  });

  it.each([
    ["link", (path: string) => symlink("elsewhere.json", path)],
    ["folder", (path: string) => mkdir(path)],
  ])("does not know the sets of a %s, and refuses to replace it", async (_, place) => {
    const { root, path } = await store();
    await place(path);
    expect(await readDocumentFreshnessSuspicionStore(root)).toMatchObject({
      droppedSetCount: null,
    });
    await expect(add(root)).rejects.toMatchObject({ code: "freshness_suspicions_unreadable" });
  });

  // Root reads a file whatever its mode, so this needs an ordinary user.
  it.skipIf(process.getuid?.() === 0)(
    "keeps a store it could not read now, and fails the update",
    async () => {
      const { root, path } = await store();
      await add(root);
      await chmod(path, 0o000);
      expect(await readDocumentFreshnessSuspicionStore(root)).toMatchObject({
        unreadable: "read_failed",
        droppedSetCount: null,
      });
      await expect(add(root)).rejects.toMatchObject({ code: "freshness_suspicions_unreadable" });
      await chmod(path, 0o600);
      expect(await readDocumentFreshnessSuspicionStore(root)).toMatchObject({
        sets: [first],
        droppedSetCount: 0,
      });
    },
  );

  it("counts a set it cannot read as dropped", async () => {
    const { root } = await store(
      JSON.stringify({ schemaVersion: 1, sets: [first, { later: true }], droppedSetCount: 2 }),
    );
    expect(await readDocumentFreshnessSuspicionStore(root)).toMatchObject({
      sets: [first],
      droppedSetCount: 3,
    });
  });

  it("answers suspicions_unreadable, never not_suspect, for a confirmation", async () => {
    const { root } = await store("null");
    expect(
      await confirmDocumentFreshnessSuspicion({
        root,
        documentPath: "docs/a.md",
        sessionDigest: null,
        now,
      }),
    ).toEqual({ status: "suspicions_unreadable" });
  });
});

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

describe("ADR-0716 pointer edges", () => {
  const entry = (
    settlement: DocumentFreshnessSettlementObservation["settlement"],
    minute: number,
    lineHash = "sha256:line",
  ): DocumentFreshnessSettlementObservation => ({
    documentPath: "docs/foundation/code-convention.md",
    target: "path:scripts/code-convention-reviews.json",
    lineHash,
    settlement,
    occurredAt: `2026-12-04T00:${String(minute).padStart(2, "0")}:00.000Z`,
  });
  const key = documentFreshnessPointerKey(
    "docs/foundation/code-convention.md",
    "path:scripts/code-convention-reviews.json",
    "sha256:line",
  );

  it("becomes a pointer after three confirmations in a row of the same line", () => {
    expect(documentFreshnessPointerEdges([entry("confirmed", 1), entry("confirmed", 2)]).size).toBe(
      0,
    );
    expect(
      documentFreshnessPointerEdges([
        entry("confirmed", 1),
        entry("confirmed", 2),
        entry("confirmed", 3),
      ]),
    ).toEqual(new Set([key]));
  });

  it("breaks the streak on an update or an edit to the naming line", () => {
    expect(
      documentFreshnessPointerEdges([
        entry("confirmed", 1),
        entry("updated", 2),
        entry("confirmed", 3),
        entry("confirmed", 4),
      ]).size,
    ).toBe(0);
    expect(
      documentFreshnessPointerEdges([
        entry("confirmed", 1),
        entry("confirmed", 2),
        entry("confirmed", 3, "sha256:edited"),
      ]).size,
    ).toBe(0);
  });
});

describe("ADR-0716 header grammar and policy", () => {
  it("reads Changes: and Contract: as outgoing amends", () => {
    const header = parseDocumentHeader({
      path: "docs/decisions/0687-store.md",
      content: [
        "# ADR-0687: Store",
        "",
        "Status: `accepted`",
        "Changes: [AGENTS.md invariant 4](../../AGENTS.md#invariants) (what is canonical)",
        "Contract: [Freshness](../specifications/freshness.md), ADR-0463",
      ].join("\n"),
    });
    expect(header.targets).toEqual([
      {
        relation: "amends",
        direction: "outgoing",
        target: { kind: "path", path: "AGENTS.md" },
        line: 4,
      },
      {
        relation: "amends",
        direction: "outgoing",
        target: { kind: "path", path: "docs/specifications/freshness.md" },
        line: 5,
      },
      {
        relation: "amends",
        direction: "outgoing",
        target: { kind: "adr", number: "0463" },
        line: 5,
      },
    ]);
  });

  it("validates record roots and the summary threshold", () => {
    expect(
      documentFreshnessPolicySectionValid({ recordRoots: ["docs/decisions", ".changes"] }),
    ).toBe(true);
    expect(documentFreshnessPolicySectionValid({ recordRoots: ["../outside"] })).toBe(false);
    expect(documentFreshnessPolicySectionValid({ recordRoots: [".lervo/state"] })).toBe(false);
    expect(documentFreshnessPolicySectionValid({ summaryMinimumAreas: 1 })).toBe(false);
    expect(documentFreshnessPolicySectionValid({ summaryMinimumAreas: 3 })).toBe(true);
    expect(documentFreshnessPolicy({}).recordRoots).toEqual(
      defaultDocumentFreshnessPolicy.recordRoots,
    );
    expect(
      documentFreshnessPolicy({ documentFreshness: { recordRoots: ["notes"] } }).recordRoots,
    ).toEqual(["notes"]);
  });
});

describe("ADR-0716 document_unconnected", () => {
  it("separates documents a code change reaches from those it never reaches", async () => {
    const web = buildRelationWeb({
      documents: [
        { path: "docs/a.md", content: "# A\n\nRun `src/a.ts`.\n", role: "canonical_documents" },
        { path: "docs/b.md", content: "# B\n\nUses @lervo/core.\n", role: "canonical_documents" },
        { path: "docs/c.md", content: "# C\n\nSee [A](a.md).\n", role: "canonical_documents" },
        {
          path: "docs/old.md",
          content: "---\nstatus: superseded\n---\n\n# Old\n",
          role: "canonical_documents",
        },
        {
          path: "docs/decisions/0001-d.md",
          content: "# ADR-0001: D\n",
          role: "canonical_documents",
        },
      ],
      trackedFiles: ["src/a.ts", "packages/core/package.json"],
      packages: [{ name: "@lervo/core", directory: "packages/core" }],
      commands: [],
      lineage: [],
      archiveScopes: [],
      observedRevision: null,
    }).web;
    const root = await mkdtemp(join(tmpdir(), "lervo-suspicions-"));
    directories.push(root);
    const store = join(root, "relation-web.sqlite");
    writeRelationWebStore(store, web, new Date().toISOString(), []);
    const asked: string[] = [];
    const unconnected = (documents: ConnectionDocuments) =>
      documentFreshnessUnconnected(
        {
          documents: documents.documents,
          edgesOf: (path) => (asked.push(path), documents.edgesOf(path)),
        },
        ({ path, historical }) => !historical && !path.startsWith("docs/decisions/"),
      );
    expect(unconnected(connectionDocumentsOfWeb(web))).toEqual(["docs/c.md"]);
    asked.length = 0;
    const stored = readStoredRelationWeb(store, (database) =>
      unconnected(storedConnectionDocuments(database)),
    );
    expect(stored).toEqual(["docs/c.md"]);
    // Edges of records and historical documents are never read.
    expect(asked.sort()).toEqual(["docs/a.md", "docs/b.md", "docs/c.md"]);
  });

  it("counts a strong edge of the document's own only", () => {
    const own = { kind: "names_path", from: "path:docs/a.md", to: "path:src/a.ts" } as const;
    const unconnected = (edge: ConnectionEdge) =>
      documentFreshnessUnconnected(
        { documents: [{ path: "docs/a.md", historical: false }], edgesOf: () => [edge] },
        () => true,
      );
    expect(unconnected({ ...own, strength: "strong" })).toEqual([]);
    expect(unconnected({ ...own, strength: "weak" })).toEqual(["docs/a.md"]);
    expect(unconnected({ ...own, from: "path:docs/b.md", strength: "strong" })).toEqual([
      "docs/a.md",
    ]);
  });

  it("aggregates into one finding with the count and at most 8 paths", () => {
    expect(documentUnconnectedIssue([])).toBeNull();
    const issue = documentUnconnectedIssue(
      Array.from({ length: 10 }, (_, index) => `docs/${index}.md`),
    );
    expect(issue).toMatchObject({ code: "document_unconnected", severity: "warning", path: "." });
    expect(issue!.message).toContain("10 living documents");
    expect(issue!.message).toContain("docs/7.md and 2 more");
    expect(issue!.message).not.toContain("docs/8.md");
  });
});
