import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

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

const { keepDocumentLinks, linksOfDocuments, lookAtDocuments, readDocumentLinks } =
  await import("../src/document-link-readings.js");
const { refreshRelationWeb } = await import("../src/relation-web-refresh.js");
const { RELATION_WEB_STATE_PATH } = await import("../src/relation-web-store.js");

const GUIDE = "docs/guide.md";
const OTHER = "docs/other.md";

describe("the links of documents that were not written since", () => {
  let root: string;
  // A reading this long after the last write may trust a file's stamp.
  const later = () => new Date(Date.now() + 60_000);
  const put = async (path: string, content: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  const store = () => join(root, RELATION_WEB_STATE_PATH);
  const change = (sql: string) => {
    const database = openSqliteDatabase(store(), { busyTimeoutMs: 1_000 });
    database.exec(sql);
    database.close();
  };
  const readAll = async (at: string, now = later()) => {
    const seen = await lookAtDocuments(at);
    return { files: seen.files, readings: await readDocumentLinks(seen, now) };
  };
  /** One reading that keeps what it read, and the documents it read. */
  const look = async (now = later()) => {
    read.length = 0;
    const { files, readings } = await readAll(root, now);
    const documents = read.map((path) => relative(root, path)).sort();
    expect(documents).toEqual([...readings.read.keys()].sort());
    return { files, readings, documents, notKept: keepDocumentLinks(root, readings) };
  };
  /** What a checkout without anything kept answers. */
  const fresh = async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), "lervo-links-fresh-"));
    try {
      execFileSync("cp", ["-R", `${root}/.`, elsewhere]);
      await rm(join(elsewhere, ".lervo"), { recursive: true, force: true });
      const { files, readings } = await readAll(elsewhere);
      return { files, documents: plain(readings) };
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  };
  const plain = (readings: Awaited<ReturnType<typeof readDocumentLinks>>) =>
    [...linksOfDocuments(readings)].map(([path, links]) => ({
      path,
      contentHash: readings.documents.get(path)?.contentHash,
      ...links,
    }));

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "lervo-links-"));
    execFileSync("git", ["-C", root, "init", "-q"]);
    await put(".gitignore", ".lervo/\n");
    await put(GUIDE, "# Guide\n\n[other](other.md)\n\n[gone](gone.md)\n");
    await put(OTHER, "---\nstatus: superseded\n---\n# Other\n\n[guide](guide.md)\n");
    await refreshRelationWeb(root, { commands: [], now: later() });
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it("reads every document once, and none while nothing changes", async () => {
    expect(await look()).toMatchObject({ documents: [GUIDE, OTHER], notKept: null });
    const { readings, documents } = await look();
    expect(documents).toEqual([]);
    expect(plain(readings)).toEqual((await fresh()).documents);
    expect(readings.documents.get(OTHER)?.markedHistorical).toBe(true);
    expect(linksOfDocuments(readings).get(GUIDE)?.links).toEqual([
      { line: 3, target: OTHER },
      { line: 5, target: "docs/gone.md" },
    ]);
  });

  it("answers as a reading of everything does, and reads only what each change wrote", async () => {
    await look();
    const steps: [string, () => Promise<unknown>, string[]][] = [
      ["an edit", () => put(GUIDE, "# Guide\n\n[new](new.md)\n"), [GUIDE]],
      ["a new document", () => put("docs/new.md", "[guide](guide.md)\n"), ["docs/new.md"]],
      ["the same bytes again", () => put(GUIDE, "# Guide\n\n[new](new.md)\n"), [GUIDE]],
      ["a removal", () => rm(join(root, OTHER)), []],
      ["a file no document is", () => put("src/a.ts", ""), []],
      ["a return", () => put(OTHER, "# Back\n"), [OTHER]],
      ["a link", () => symlink("guide.md", join(root, "docs/linked.md")), ["docs/linked.md"]],
      ["its target", () => put(GUIDE, "[x](x.md)\n"), [GUIDE, "docs/linked.md"]],
    ];
    for (const [name, step, expected] of steps) {
      await step();
      const { files: listed, readings, documents, notKept } = await look();
      expect({ name, documents, notKept }).toEqual({ name, documents: expected, notKept: null });
      const { files, documents: all } = await fresh();
      expect({ name, files: listed, documents: plain(readings) }).toEqual({
        name,
        files,
        documents: all,
      });
      expect({ name, documents: (await look()).documents }).toEqual({ name, documents: [] });
    }
  });

  it("gives a digest that a look has until a document is written, added, or removed", async () => {
    const seen = async () => (await lookAtDocuments(root)).stampDigest;
    const steps: (() => Promise<unknown>)[] = [
      () => put(GUIDE, "# Guide\n"),
      () => put(GUIDE, "# Guide\n"),
      () => put("docs/new.md", "# New\n"),
      () => rm(join(root, "docs/new.md")),
    ];
    for (const step of steps) {
      const { stampDigest } = (await look()).readings;
      expect(await seen()).toBe(stampDigest);
      await step();
      expect(await seen()).not.toBe(stampDigest);
    }
    // Too recent for a stamp to say that nothing was written since.
    await put(GUIDE, "# Again\n");
    expect((await look(new Date())).readings.stampDigest).toBeNull();
  });

  it("parses no kept links to tell that nothing changed", async () => {
    await look();
    const parse = vi.spyOn(JSON, "parse");
    try {
      const { readings } = await readAll(root);
      expect(parse).not.toHaveBeenCalled();
      linksOfDocuments(readings);
      expect(parse).toHaveBeenCalledTimes(2);
    } finally {
      parse.mockRestore();
    }
  });

  it("finds an edit of the same size whose modification time was put back", async () => {
    await look();
    const time = new Date("2026-01-01T00:00:00Z");
    await put(GUIDE, "# Guide\n\n[other](OTHER.md)\n\n[gone](gone.md)\n");
    await utimes(join(root, GUIDE), time, time);
    const { readings, documents } = await look();
    expect(documents).toEqual([GUIDE]);
    expect(linksOfDocuments(readings).get(GUIDE)?.links[0]).toEqual({
      line: 3,
      target: "docs/OTHER.md",
    });
  });

  it("reads a document again that changed too recently to vouch for", async () => {
    await look(new Date());
    expect((await look()).documents).toEqual([GUIDE, OTHER]);
    expect((await look()).documents).toEqual([]);
  });

  it("takes no links of earlier bytes once a relation web refresh stored the new file", async () => {
    await look();
    await put(GUIDE, "[new](new.md)\n");
    await refreshRelationWeb(root, { commands: "stored", now: later() });
    const { readings, documents } = await look();
    expect(documents).toEqual([GUIDE]);
    expect(linksOfDocuments(readings).get(GUIDE)?.links).toEqual([
      { line: 1, target: "docs/new.md" },
    ]);
  });

  it.each([
    ["another extractor version found them", "UPDATE document_links SET extractor_version = 1"],
    ["the store was written before links were kept", "DROP TABLE document_links"],
  ])("reads every document again when %s", async (_name, sql) => {
    await look();
    change(sql);
    expect((await look()).documents).toEqual([GUIDE, OTHER]);
    expect((await look()).documents).toEqual([]);
  });

  it("forgets the links of a removed document", async () => {
    await look();
    await rm(join(root, OTHER));
    await put(GUIDE, "# Guide\n");
    await look();
    const database = openSqliteDatabase(store(), { busyTimeoutMs: 1_000, readOnly: true });
    expect(database.prepare("SELECT path FROM document_links").all()).toEqual([{ path: GUIDE }]);
    database.close();
  });

  it("leaves the relation web's next refresh nothing to read", async () => {
    await put(GUIDE, "# Guide\n\n[other](other.md)\n\n[gone](gone.md)\n");
    await look();
    read.length = 0;
    expect(await refreshRelationWeb(root, { commands: "stored", now: later() })).toMatchObject({
      status: "current",
      extracted: 0,
      reused: 2,
    });
    expect(read).toEqual([]);
  });

  it("does not make the relation web take an edited document for one it extracted", async () => {
    await look();
    await put(GUIDE, "# Guide\n\n[new](new.md)\n");
    await look();
    const outcome = await refreshRelationWeb(root, { commands: "stored", now: later() });
    if (outcome.status !== "current") throw new Error(outcome.message);
    expect(outcome.extracted).toBe(1);
    expect(outcome.web.documents.get(GUIDE)?.edges.map((edge) => edge.to)).toEqual([
      "path:docs/new.md",
    ]);
  });

  it("makes no store of its own, and says so", async () => {
    await rm(store());
    expect((await look()).notKept).toBe("no relation web is stored");
    expect(existsSync(store())).toBe(false);
  });

  it("gives the reason a store refuses, and the same answer", async () => {
    change(
      "CREATE TRIGGER refused BEFORE INSERT ON document_files BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    await put(GUIDE, "[new](new.md)\n");
    const { readings, notKept } = await look();
    expect(notKept).toBe("refused");
    expect(plain(readings)).toEqual((await fresh()).documents);
    // Links and files are kept together or not at all.
    expect((await look()).documents).toEqual([GUIDE, OTHER]);
  });
});
