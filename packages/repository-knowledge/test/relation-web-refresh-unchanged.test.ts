import { execFileSync } from "node:child_process";
import type { BigIntStats } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openSqliteDatabase } from "@lervo/sqlite-connection";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";

// Every Markdown file read is recorded. `afterRead` runs once the named file was read, and `stamps`
// answers a file's stat with an earlier one, as a filesystem does for two writes in one tick.
const files = vi.hoisted(() => ({
  read: [] as string[],
  afterRead: new Map<string, () => Promise<void>>(),
  stamps: new Map<string, unknown>(),
  unreadable: new Map<string, string>(),
}));

vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const readFile = async (path: string, ...rest: unknown[]) => {
    const content = await (real.readFile as (...args: unknown[]) => Promise<unknown>)(
      path,
      ...rest,
    );
    if (String(path).endsWith(".md")) files.read.push(String(path));
    const then = files.afterRead.get(String(path));
    files.afterRead.delete(String(path));
    await then?.();
    return content;
  };
  const lookAt =
    (name: "stat" | "lstat") =>
    async (path: string, ...rest: unknown[]) => {
      const code = files.unreadable.get(String(path));
      if (code !== undefined) throw Object.assign(new Error(code), { code });
      return (
        files.stamps.get(String(path)) ??
        (await (real[name] as (...args: unknown[]) => Promise<unknown>)(path, ...rest))
      );
    };
  const changed = { readFile, stat: lookAt("stat"), lstat: lookAt("lstat") };
  return { ...real, ...changed, default: { ...real, ...changed } };
});

const { stat } = await import("node:fs/promises");
const { readCurrentRelationWeb, refreshRelationWeb } =
  await import("../src/relation-web-refresh.js");
const { readRelationDocumentFiles } = await import("../src/relation-web-store-files.js");
const { RELATION_WEB_STATE_PATH } = await import("../src/relation-web-store.js");

const RUNTIME = "docs/specs/runtime.md";
const OLD = "docs/specs/old.md";
const PLAIN = "docs/notes/plain.md";

describe("a relation web refresh of files that were not written since", () => {
  let root: string;
  // A refresh this long after the last write may trust a file's stamp; the clock only moves on.
  let later: number;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "lervo-web-unchanged-"));
    later = Date.now() + 60_000;
    const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args]);
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Someone");
    git("config", "user.email", "someone@example.com");
    await applyInitPlan(await createInitPlan({ root, projectId: "prj_webunchanged" }));
    await write("src/a.ts", "export const a = 1;\n");
    await write("src/b.ts", "export const b = 1;\n");
    await write(RUNTIME, "# Runtime\n\nSee `src/a.ts`.\n");
    await write(OLD, "---\nstatus: historical\n---\n\n# Old\n");
    await write(PLAIN, "# Plain\n");
    git("add", "-A");
    git("commit", "-q", "-m", "start");
  });
  afterEach(async () => {
    files.afterRead.clear();
    files.stamps.clear();
    files.unreadable.clear();
    await rm(root, { recursive: true, force: true });
  });

  async function write(path: string, content: string): Promise<void> {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  }

  async function refresh(now = new Date((later += 60_000))) {
    files.read = [];
    const outcome = await refreshRelationWeb(root, { commands: [], now });
    if (outcome.status !== "current") throw new Error(outcome.message);
    const targets = outcome.web.documents.get(RUNTIME)!.edges.map((edge) => edge.to);
    return {
      web: outcome.web,
      extracted: outcome.extracted,
      targets,
      read: files.read.map((path) => relative(root, path)).filter((path) => path in known),
    };
  }
  const known = { [RUNTIME]: true, [OLD]: true, [PLAIN]: true };

  const storedFiles = () => readRelationDocumentFiles(resolve(root, RELATION_WEB_STATE_PATH));

  function sql(statement: string): void {
    const database = openSqliteDatabase(resolve(root, RELATION_WEB_STATE_PATH), {
      busyTimeoutMs: 1_000,
    });
    try {
      database.exec(statement);
    } finally {
      database.close();
    }
  }

  it("reads only the document that was written, and builds the web it built before", async () => {
    const first = await refresh();
    expect(first.read.sort()).toEqual([PLAIN, OLD, RUNTIME]);
    const second = await refresh();
    expect(second.read).toEqual([]);
    expect(second.extracted).toBe(0);
    expect([...second.web.documents]).toEqual([...first.web.documents]);
    expect(second.web.documents.get(OLD)?.historical).toBe(true);

    await write(RUNTIME, "# Runtime\n\nSee `src/b.ts`.\n");
    const third = await refresh();
    expect(third.read).toEqual([RUNTIME]);
    expect(third.extracted).toBe(1);
    expect(third.targets).not.toEqual(first.targets);
  });

  it("builds the web a first build makes of the same files, its indexes included", async () => {
    await refresh();
    await write(RUNTIME, "# Runtime\n\nSee `src/b.ts` and [old](old.md).\n");
    await rm(resolve(root, PLAIN));
    const { web } = await refresh();
    await rm(resolve(root, RELATION_WEB_STATE_PATH));
    const first = await refresh();
    expect(first.extracted).toBe(first.web.documents.size);
    expect(web).toEqual(first.web);
    expect(web.inbound.size).toBeGreaterThan(0);
  });

  it("answers from the stored web at its commit, and from the files once the commit moved", async () => {
    const { web } = await refresh();
    files.read = [];
    // A build would read this uncommitted edit.
    await write(RUNTIME, "# Runtime\n\nSee `src/b.ts`.\n");
    expect(await readCurrentRelationWeb(root)).toEqual(web);
    expect(files.read).toEqual([]);

    await write("docs/notes/later.md", "# Later\n");
    execFileSync("git", ["-C", root, "add", "-A"]);
    execFileSync("git", ["-C", root, "commit", "-q", "-m", "later"]);
    const moved = await readCurrentRelationWeb(root);
    expect(moved.documents.has("docs/notes/later.md")).toBe(true);
    expect(moved.observedRevision).not.toBeNull();
  });

  it("sees a second edit in the same instant, whose stat equals the first one's", async () => {
    const before = await refresh(new Date());
    const file = resolve(root, RUNTIME);
    const stamp = (await stat(file, { bigint: true })) as BigIntStats;
    await write(RUNTIME, "# Runtime\n\nSee `src/b.ts`.\n");
    files.stamps.set(file, stamp);
    const after = await refresh();
    expect(after.read).toContain(RUNTIME);
    expect(after.extracted).toBe(1);
    expect(after.targets).not.toEqual(before.targets);
  });

  it("sees an edit made while the refresh was reading the file", async () => {
    files.afterRead.set(resolve(root, RUNTIME), () =>
      write(RUNTIME, "# Runtime\n\nSee `src/b.ts`, now longer.\n"),
    );
    const before = await refresh();
    const after = await refresh();
    expect(after.read).toEqual([RUNTIME]);
    expect(after.targets).not.toEqual(before.targets);
  });

  it("reads a document written again with the same bytes once, not at every refresh", async () => {
    await refresh();
    const before = storedFiles().get(RUNTIME);
    await utimes(resolve(root, RUNTIME), new Date(0), new Date(0));
    expect((await refresh()).read).toEqual([RUNTIME]);
    expect(storedFiles().get(RUNTIME)?.stamp).not.toBe(before?.stamp);
    expect((await refresh()).read).toEqual([]);
  });

  it("skips a Markdown link that no file is behind, and builds the rest", async () => {
    const before = await refresh();
    await symlink("loop.md", resolve(root, "docs/specs/loop.md"));
    await symlink("missing.md", resolve(root, "docs/specs/dead.md"));
    const after = await refresh();
    expect([...after.web.documents]).toEqual([...before.web.documents]);
  });

  it("drops a deleted document and keeps the rest unread", async () => {
    await refresh();
    await rm(resolve(root, PLAIN));
    const after = await refresh();
    expect(after.read).toEqual([]);
    expect(after.web.documents.has(PLAIN)).toBe(false);
    expect([...storedFiles().keys()]).not.toContain(PLAIN);
    expect(storedFiles().size).toBe(after.web.documents.size);
  });

  it("is stale, and keeps the stored web, when a document's file cannot be looked at", async () => {
    await refresh();
    files.unreadable.set(resolve(root, PLAIN), "EACCES");
    const failed = await refreshRelationWeb(root, { commands: [], now: new Date(later) });
    expect(failed).toMatchObject({ status: "stale", code: "relation_web_stale" });
    expect(failed.web?.documents.has(PLAIN)).toBe(true);
  });

  it("applies a changed document layout to documents it does not read", async () => {
    const before = (await refresh()).web.documents.get(PLAIN);
    expect(before?.historical).toBe(false);
    const layout = ".lervo/knowledge/document-layout.yaml";
    const taxonomy = parse(await readFile(resolve(root, layout), "utf8"));
    taxonomy.documentPolicy.roles[1].path = PLAIN;
    taxonomy.documentPolicy.capacity.overrides = [
      {
        scopePath: dirname(PLAIN),
        role: "archive",
        maxDirectDocuments: 32,
        maxDocumentBearingChildDirectories: 32,
      },
    ];
    await write(layout, stringify(taxonomy));
    const after = await refresh();
    expect(after.read).toEqual([]);
    expect(after.web.documents.get(PLAIN)).toMatchObject({
      historical: true,
      role: "canonical_documents",
    });
    expect(before?.role).not.toBe("canonical_documents");
  });

  it.each([
    ["an older release stored the document last", "UPDATE documents SET content_hash = 'other'"],
    ["another extractor version stored it", "UPDATE documents SET extractor_version = 0"],
    ["the store was written before files were kept", "DROP TABLE document_files"],
  ])("reads every document again when %s", async (_, statement) => {
    const before = await refresh();
    sql(statement);
    const after = await refresh();
    expect(after.read.sort()).toEqual([PLAIN, OLD, RUNTIME]);
    expect([...after.web.documents]).toEqual([...before.web.documents]);
    expect((await refresh()).read).toEqual([]);
  });
});
