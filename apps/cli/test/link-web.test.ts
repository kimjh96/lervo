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
