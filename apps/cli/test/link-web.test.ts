import { describe, expect, it } from "vitest";

import { buildDocumentLinkWeb } from "@lervo/repository-knowledge";

describe("document link web", () => {
  it("finds broken links and orphan canonical documents", () => {
    const documents = [
      {
        path: "docs/decisions/0002-new.md",
        content: "# New\n\nAmends: [ADR-0001](0001-old.md)\n\nSee [missing](0009-gone.md).\n",
      },
      { path: "docs/decisions/0001-old.md", content: "# Old\n\nNo back-link.\n" },
      {
        path: "docs/decisions/0003-linked.md",
        content: "# Linked\n\nAmends: [ADR-0001](0001-old.md)\n",
      },
      { path: "docs/index.md", content: "[New](decisions/0002-new.md)\n" },
      {
        path: "docs/decisions/0000-history.md",
        content: "---\nstatus: superseded\n---\n# History\n\n[gone](nowhere.md)\n",
      },
    ];
    const web = buildDocumentLinkWeb({
      documents,
      trackedPaths: new Set([
        ...documents.map((document) => document.path),
        "docs",
        "docs/decisions",
      ]),
      canonical: (path) => path.startsWith("docs/decisions/"),
      archiveScopes: ["docs/archive"],
    });
    expect(web.broken).toEqual([
      { path: "docs/decisions/0002-new.md", line: 5, target: "docs/decisions/0009-gone.md" },
    ]);
    expect(web.orphans).toEqual(["docs/decisions/0003-linked.md"]);
  });
});

describe("link web review cases", () => {
  it("spends no link bound on code references", () => {
    const codeReferences = Array.from(
      { length: 600 },
      (_, index) => `\`src/file-${index}.ts\``,
    ).join(" ");
    const documents = [
      { path: "docs/big.md", content: `# Big\n\n${codeReferences}\n\n[gone](gone.md)\n` },
    ];
    const web = buildDocumentLinkWeb({
      documents,
      trackedPaths: new Set(documents.map((document) => document.path)),
      canonical: () => false,
      archiveScopes: [],
    });
    // Code references no longer spend the link bound, so the broken link is still found.
    expect(web.broken).toEqual([{ path: "docs/big.md", line: 5, target: "docs/gone.md" }]);
    expect(web.truncated).toEqual([]);
  });
});

describe("link web projection", () => {
  it("rebuilds only when tracked Markdown changes and ignores generated outputs", async () => {
    const { execFileSync } = await import("node:child_process");
    const { mkdir, mkdtemp, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { serializeDecisionTaxonomy } = await import("@lervo/project");
    const { readLinkWeb, refreshLinkWeb } = await import("../src/link-web-projection.js");
    const root = await mkdtemp(join(tmpdir(), "lervo-link-web-"));
    execFileSync("git", ["-C", root, "init", "-q"]);
    await mkdir(join(root, ".lervo/knowledge"), { recursive: true });
    await mkdir(join(root, ".lervo/generated"), { recursive: true });
    await mkdir(join(root, "docs"), { recursive: true });
    await writeFile(
      join(root, ".lervo/knowledge/document-layout.yaml"),
      serializeDecisionTaxonomy(),
    );
    await writeFile(join(root, ".lervo/generated/out.md"), "[x](missing.md)\n");
    await writeFile(join(root, "docs/guide.md"), "# Guide\n\n[gone](gone.md)\n");
    const first = await refreshLinkWeb(root, new Date("2026-11-01T00:00:00Z"));
    expect(first).toMatchObject({ documentCount: 1, brokenCount: 1 });
    const again = await refreshLinkWeb(root, new Date("2026-11-01T00:30:00Z"));
    expect(again.observedAt).toBe(first.observedAt);
    // Adding the missing target fixes the link without touching any Markdown.
    await writeFile(join(root, "docs/gone.md"), "# Gone\n");
    const added = await refreshLinkWeb(root, new Date("2026-11-01T02:00:00Z"));
    expect(added).toMatchObject({ brokenCount: 0, observedAt: "2026-11-01T02:00:00.000Z" });
    // A same-size edit with the same modification time still rebuilds.
    const { utimes, stat } = await import("node:fs/promises");
    const before = await stat(join(root, "docs/guide.md"));
    await writeFile(join(root, "docs/guide.md"), "# Guide\n\n[gone](goNE.md)\n");
    await utimes(join(root, "docs/guide.md"), before.atime, before.mtime);
    const edited = await refreshLinkWeb(root, new Date("2026-11-01T03:00:00Z"));
    expect(edited).toMatchObject({ brokenCount: 1 });
    // Unchanged input past an hour is re-observed rather than left to expire.
    const idle = await refreshLinkWeb(root, new Date("2026-11-02T03:00:00Z"));
    expect(idle).toMatchObject({ brokenCount: 1, observedAt: "2026-11-02T03:00:00.000Z" });
    expect(await readLinkWeb(root)).toEqual(idle);
  });

  it("makes the governing index again when the record roots change, with the same Markdown", async () => {
    const { execFileSync } = await import("node:child_process");
    const { mkdir, mkdtemp, rm, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { serializeDecisionTaxonomy } = await import("@lervo/project");
    const { defaultRepositoryKnowledgePolicy, documentsLeftOutAt, documentsNamingFile } =
      await import("@lervo/repository-knowledge");
    const { refreshLinkWeb } = await import("../src/link-web-projection.js");
    const { readGoverningIndex } = await import("../src/turn-governance.js");
    const root = await mkdtemp(join(tmpdir(), "lervo-link-web-"));
    try {
      execFileSync("git", ["-C", root, "init", "-q"]);
      for (const folder of [".lervo/knowledge", "notes", "src"])
        await mkdir(join(root, folder), { recursive: true });
      await writeFile(
        join(root, ".lervo/knowledge/document-layout.yaml"),
        serializeDecisionTaxonomy(),
      );
      const policy = join(root, ".lervo/knowledge/policy.yaml");
      const declare = (recordRoots: string[]) =>
        writeFile(
          policy,
          JSON.stringify({
            ...defaultRepositoryKnowledgePolicy,
            documentFreshness: { recordRoots },
          }),
        );
      await declare([]);
      await writeFile(join(root, "src/a.ts"), "");
      await writeFile(join(root, "notes/a.md"), "# A\n\n`src/a.ts`\n");
      await refreshLinkWeb(root, new Date("2026-11-01T00:00:00Z"));
      const before = (await readGoverningIndex(root))!;
      expect(documentsNamingFile(before, "src/a.ts")).toEqual(["notes/a.md"]);
      await declare(["notes"]);
      await refreshLinkWeb(root, new Date("2026-11-01T00:01:00Z"));
      const after = (await readGoverningIndex(root))!;
      expect(documentsNamingFile(after, "src/a.ts")).toEqual([]);
      expect(documentsLeftOutAt(after, "src/a.ts")).toEqual([
        { reason: "record", count: 1, documents: ["notes/a.md"] },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps the links and says why when the governing index is over its bound", async () => {
    const { execFileSync } = await import("node:child_process");
    const { mkdir, mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { serializeDecisionTaxonomy } = await import("@lervo/project");
    const { readLinkWeb, refreshLinkWeb } = await import("../src/link-web-projection.js");
    const { readGoverningIndex } = await import("../src/turn-governance.js");
    const root = await mkdtemp(join(tmpdir(), "lervo-link-web-"));
    execFileSync("git", ["-C", root, "init", "-q"]);
    const decisions = join(root, "docs/decisions");
    await mkdir(decisions, { recursive: true });
    await mkdir(join(root, ".lervo/knowledge"), { recursive: true });
    await writeFile(
      join(root, ".lervo/knowledge/document-layout.yaml"),
      serializeDecisionTaxonomy(),
    );
    const document = (paths: readonly string[]) =>
      `# ADR: D\n\nStatus: \`accepted\`\n\n[gone](gone.md)\n\n${paths.map((path) => `\`${path}\``).join("\n\n")}\n`;
    await writeFile(join(decisions, "0001-small.md"), document(["packages/a/src/one.ts"]));
    const small = await refreshLinkWeb(root, new Date("2026-11-01T00:00:00Z"));
    expect(small.governingIndexTooLargeBytes).toBeUndefined();
    expect((await readGoverningIndex(root))?.entries).toHaveProperty("packages/a/src/one.ts");

    // Sixty documents of a thousand long paths each make an index over its 4 MiB.
    const long = "long-directory-name/".repeat(6);
    const large = Array.from({ length: 60 }, (_, at) => join(decisions, `1${at + 100}-large.md`));
    for (const [at, path] of large.entries())
      await writeFile(
        path,
        document(Array.from({ length: 1000 }, (_, i) => `packages/p-${at}/src/${long}m-${i}.ts`)),
      );
    const over = await refreshLinkWeb(root, new Date("2026-11-01T00:10:00Z"));
    expect(over).toMatchObject({ documentCount: 61, brokenCount: 61 });
    expect(over.governingIndexTooLargeBytes).toBeGreaterThan(4 * 1024 * 1024);
    expect(await readLinkWeb(root)).toEqual(over);
    // The earlier, smaller index no longer matches the documents, so it is not read as current.
    expect(await readGoverningIndex(root)).toBeNull();
    // The same documents would give the same answer, so the next look makes nothing again.
    expect(await refreshLinkWeb(root, new Date("2026-11-01T00:20:00Z"))).toEqual(over);
    // A release with another bound judges the size again instead of trusting the note.
    const file = join(root, ".lervo/state/governing-index.json");
    const note = JSON.parse(await readFile(file, "utf8")) as { tooLarge: object };
    await writeFile(file, JSON.stringify({ ...note, tooLarge: { bytes: 2, maximumBytes: 1 } }));
    expect((await refreshLinkWeb(root, new Date("2026-11-01T00:30:00Z"))).observedAt).toBe(
      "2026-11-01T00:30:00.000Z",
    );

    for (const path of large) await rm(path);
    const again = await refreshLinkWeb(root, new Date("2026-11-01T00:40:00Z"));
    expect(again.governingIndexTooLargeBytes).toBeUndefined();
    expect((await readGoverningIndex(root))?.entries).toHaveProperty("packages/a/src/one.ts");
    await rm(root, { recursive: true, force: true });
  }, 60_000);

  it("counts amendments from the relation web, and leaves them unknown when it cannot refresh", async () => {
    const { execFileSync } = await import("node:child_process");
    const { mkdir, mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { DatabaseSync } = await import("node:sqlite");
    const { serializeDecisionTaxonomy } = await import("@lervo/project");
    const { readRelationWebStore, RELATION_WEB_STATE_PATH } =
      await import("@lervo/repository-knowledge");
    const { readLinkWeb, refreshLinkWeb } = await import("../src/link-web-projection.js");
    const root = await mkdtemp(join(tmpdir(), "lervo-link-web-"));
    execFileSync("git", ["-C", root, "init", "-q"]);
    const decisions = join(root, "docs/decisions");
    await mkdir(decisions, { recursive: true });
    await mkdir(join(root, ".lervo/knowledge"), { recursive: true });
    await writeFile(
      join(root, ".lervo/knowledge/document-layout.yaml"),
      serializeDecisionTaxonomy(),
    );
    await writeFile(join(decisions, "0001-old.md"), "# ADR-0001: Old\n\nStatus: `accepted`\n");
    await writeFile(
      join(decisions, "0002-new.md"),
      "# ADR-0002: New\n\nStatus: `accepted`\nAmends: [ADR-0001](0001-old.md)\n",
    );
    const now = new Date("2026-11-01T00:00:00Z");
    expect(await refreshLinkWeb(root, now)).toMatchObject({
      missingBacklinkCount: 1,
      missingBacklinks: [
        { path: "docs/decisions/0002-new.md", target: "docs/decisions/0001-old.md" },
      ],
    });
    // A summary an earlier release wrote counted by another definition, so it is never read.
    const state = join(root, ".lervo/state/link-web.json");
    const stored = JSON.parse(await readFile(state, "utf8")) as Record<string, unknown>;
    await writeFile(state, JSON.stringify({ ...stored, schemaVersion: 1 }), { mode: 0o600 });
    expect(await readLinkWeb(root)).toBeNull();
    // A store whose write fails rolls back and still holds the web of before this change, whose one
    // missing line is not this repository's count: unknown (pli_ab4d59f6).
    const webStore = join(root, RELATION_WEB_STATE_PATH);
    await writeFile(
      join(decisions, "0003-newer.md"),
      "# ADR-0003: Newer\n\nStatus: `accepted`\nAmends: [ADR-0001](0001-old.md)\n",
    );
    const refuseWrites = new DatabaseSync(webStore);
    refuseWrites.exec(
      "CREATE TRIGGER refused BEFORE INSERT ON documents BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    refuseWrites.close();
    expect(await refreshLinkWeb(root, now)).toMatchObject({
      missingBacklinkCount: null,
      missingBacklinks: [],
    });
    expect(readRelationWebStore(webStore)?.documents.size).toBe(2);
    // The same documents are counted again once the store can be written.
    const allowWrites = new DatabaseSync(webStore);
    allowWrites.exec("DROP TRIGGER refused");
    allowWrites.close();
    expect(await refreshLinkWeb(root, now)).toMatchObject({ missingBacklinkCount: 2 });
    // A store that cannot be opened at all is as unknown, not zero.
    await rm(webStore, { force: true });
    await mkdir(webStore);
    await rm(join(decisions, "0003-newer.md"));
    const stale = await refreshLinkWeb(root, now);
    expect(stale).toMatchObject({ missingBacklinkCount: null, missingBacklinks: [] });
    expect(await readLinkWeb(root)).toEqual(stale);
  });
});
