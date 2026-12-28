import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { defaultDecisionTaxonomy, serializeDecisionTaxonomy } from "@lervo/project";
import { RELATION_WEB_STATE_PATH } from "@lervo/repository-knowledge";
import { openSqliteDatabase } from "@lervo/sqlite-connection";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Every Markdown file read is recorded.
const read = vi.hoisted(() => [] as string[]);

vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const readFile = (path: string, ...rest: unknown[]) => {
    if (String(path).endsWith(".md")) read.push(String(path));
    return (real.readFile as (...args: unknown[]) => Promise<unknown>)(path, ...rest);
  };
  return { ...real, readFile, default: { ...real, readFile } };
});

const { readLinkWeb, refreshLinkWeb } = await import("../src/link-web-projection.js");

const GUIDE = "docs/guide.md";
const OTHER = "docs/other.md";
const OTHER_LAYOUT = serializeDecisionTaxonomy({
  ...defaultDecisionTaxonomy,
  maxLeafDocuments: 20,
});
const REFUSED =
  "CREATE TRIGGER refused BEFORE INSERT ON document_links BEGIN SELECT RAISE(ABORT, 'refused'); END";

describe("a look at the link web", () => {
  let root: string;
  let minutes: number;
  const put = (path: string, content: string) => writeFile(join(root, path), content);
  /** One look a minute after the last one, and the documents whose text it read. */
  const look = async (after = 1) => {
    read.length = 0;
    minutes += after;
    const summary = await refreshLinkWeb(root, new Date(Date.now() + minutes * 60_000));
    expect(await readLinkWeb(root)).toEqual(summary);
    return { summary, documents: [...new Set(read.map((path) => relative(root, path)))].sort() };
  };
  const change = (sql: string) => {
    const database = openSqliteDatabase(join(root, RELATION_WEB_STATE_PATH), {
      busyTimeoutMs: 1_000,
    });
    database.exec(sql);
    database.close();
  };

  beforeEach(async () => {
    minutes = 0;
    root = await mkdtemp(join(tmpdir(), "lervo-link-reading-"));
    execFileSync("git", ["-C", root, "init", "-q"]);
    for (const folder of [".lervo/knowledge", "docs"])
      await mkdir(join(root, folder), { recursive: true });
    await put(".lervo/knowledge/document-layout.yaml", serializeDecisionTaxonomy());
    await put(GUIDE, "# Guide\n\n[other](other.md)\n");
    await put(OTHER, "# Other\n\n[gone](gone.md)\n");
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it("reads no document while none is written, also when it observes again", async () => {
    const first = await look();
    expect(first.documents).toEqual([GUIDE, OTHER]);
    expect(first.summary).toMatchObject({ documentCount: 2, linkCount: 2, brokenCount: 1 });
    expect(first.summary).not.toHaveProperty("linksNotKept");
    expect(await look()).toEqual({ summary: first.summary, documents: [] });
    const later = await look(120);
    expect(later.documents).toEqual([]);
    expect(later.summary.observedAt > first.summary.observedAt).toBe(true);
    expect({ ...later.summary, observedAt: "" }).toEqual({ ...first.summary, observedAt: "" });
  });

  it("reads nothing stored while no document is written", async () => {
    const first = await look();
    // Without the kept links, a look that needs them reads every document.
    await rm(join(root, RELATION_WEB_STATE_PATH));
    expect(await look()).toEqual({ summary: first.summary, documents: [] });
  });

  it.each([
    ["a file no document is", () => put("gone.txt", ""), []],
    ["a removed document", () => rm(join(root, OTHER)), []],
    ["another layout", () => put(".lervo/knowledge/document-layout.yaml", OTHER_LAYOUT), []],
  ])("looks closer after %s", async (_name, step, documents) => {
    const first = await look();
    await step();
    const next = await look();
    expect(next.documents).toEqual(documents);
    expect(next.summary.inputDigest).not.toBe(first.summary.inputDigest);
    expect(next.summary.lookDigest).not.toBe(first.summary.lookDigest);
  });

  it("trusts no stamp that is too recent to say a document was not written since", async () => {
    const recent = await refreshLinkWeb(root, new Date());
    expect(recent).not.toHaveProperty("lookDigest");
    expect((await look()).summary).toHaveProperty("lookDigest");
  });

  it("says why links are not kept when only looking again finds it", async () => {
    await refreshLinkWeb(root, new Date());
    change(REFUSED);
    expect((await look()).summary).toMatchObject({ linksNotKept: "refused" });
  });

  it("makes a lost governing index again, though no document is written", async () => {
    await look();
    const index = join(root, ".lervo/state/governing-index.json");
    await rm(index);
    await look();
    expect(existsSync(index)).toBe(true);
  });

  it("reads only the document that was written, and counts as a first look does", async () => {
    await look();
    await put(GUIDE, "# Guide\n\n[other](other.md)\n\n[lost](lost.md)\n");
    const edited = await look();
    expect(edited.documents).toEqual([GUIDE]);
    expect(edited.summary).toMatchObject({ linkCount: 3, brokenCount: 2 });
    await rm(join(root, ".lervo/state"), { recursive: true });
    const first = await look();
    expect(first.documents).toEqual([GUIDE, OTHER]);
    expect({ ...first.summary, observedAt: "" }).toEqual({ ...edited.summary, observedAt: "" });
  });

  it("reads a document written again with the same bytes once", async () => {
    const first = await look();
    await put(GUIDE, "# Guide\n\n[other](other.md)\n");
    const again = await look();
    expect(again.documents).toEqual([GUIDE]);
    expect(again.summary).toEqual({ ...first.summary, lookDigest: again.summary.lookDigest });
    expect(again.summary.lookDigest).not.toBe(first.summary.lookDigest);
    expect(await look()).toEqual({ summary: again.summary, documents: [] });
  });

  it("says why links were not kept, and stops saying it once they are", async () => {
    await look();
    change(REFUSED);
    await put(GUIDE, "# Guide\n\n[lost](lost.md)\n");
    const unkept = await look();
    expect(unkept.summary).toMatchObject({ brokenCount: 2, linksNotKept: "refused" });
    // The same documents again: the answer stands, and the reason with it.
    expect(await look()).toEqual({ summary: unkept.summary, documents: [GUIDE] });
    change("DROP TRIGGER refused");
    const kept = await look();
    expect(kept.documents).toEqual([GUIDE]);
    expect(kept.summary).not.toHaveProperty("linksNotKept");
    expect(kept.summary).toMatchObject({ brokenCount: 2 });
    expect((await look()).documents).toEqual([]);
  });
});
