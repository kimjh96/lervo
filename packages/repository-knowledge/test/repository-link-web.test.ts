import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import { openSqliteDatabase, SQLITE_BUSY_TIMEOUT_MS } from "@lervo/sqlite-connection";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const files = vi.hoisted(() => ({
  /** Every Markdown file whose text was read. */
  read: [] as string[],
  /** What another process does to the named file while a look runs: once before its stat, once after its text. */
  during: null as null | {
    path: string;
    before: () => Promise<unknown>;
    after?: () => Promise<unknown>;
  },
}));

vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const readFile = async (path: string, ...rest: unknown[]) => {
    if (String(path).endsWith(".md")) files.read.push(String(path));
    const content = await (real.readFile as (...args: unknown[]) => Promise<unknown>)(
      path,
      ...rest,
    );
    if (files.during?.path === path) {
      const { after } = files.during;
      files.during = null;
      await after?.();
    }
    return content;
  };
  const lstat = async (path: string, ...rest: unknown[]) => {
    if (files.during?.path === path) {
      const { before } = files.during;
      files.during.before = async () => {};
      await before();
    }
    return (real.lstat as (...args: unknown[]) => Promise<unknown>)(path, ...rest);
  };
  return { ...real, readFile, lstat, default: { ...real, readFile, lstat } };
});

const {
  governingDocumentsFor,
  readGoverningIndex,
  RELATION_WEB_STATE_PATH,
  refreshRepositoryLinkWeb,
  REPOSITORY_KNOWLEDGE_POLICY_PATH,
} = await import("../src/index.js");

const GUIDE = "docs/guide.md";
const OTHER = "docs/other.md";
const GUIDE_TEXT = "# Guide\n\n[other](other.md)\n\n[gone](gone.md)\n\n`src/a.ts`\n";
const OLD = "docs/decisions/0001-old.md";
const NEW = "docs/decisions/0002-new.md";
const amending = (number: number) =>
  `# ADR-000${number}: New\n\nStatus: \`accepted\`\nAmends: [ADR-0001](0001-old.md)\n`;

let top: string;
let root: string;
let minutes: number;

const git = (...args: string[]) =>
  execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
const put = async (path: string, content: string) => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
};
const store = () => join(root, RELATION_WEB_STATE_PATH);
const change = (sql: string) => {
  const database = openSqliteDatabase(store(), { busyTimeoutMs: SQLITE_BUSY_TIMEOUT_MS });
  database.exec(sql);
  database.close();
};

/** What a look answers, and the documents whose text it read. */
async function lookAt(at: string, now: Date) {
  files.read.length = 0;
  const web = await refreshRepositoryLinkWeb(at, now);
  if ("failure" in web) throw new Error(web.failure);
  const documents = [...new Set(files.read.map((path) => relative(at, path)))].sort();
  return { web, documents };
}
/** A look each time a minute later, when a file's stamp can vouch that it was not written since. */
const look = (after = 1) => {
  minutes += after;
  return lookAt(root, new Date(Date.now() + minutes * 60_000));
};
const failure = async () =>
  refreshRepositoryLinkWeb(root, new Date(Date.now() + (minutes += 1) * 60_000));
const findings = ({ web }: Awaited<ReturnType<typeof look>>) => ({ ...web, observedAt: "" });
const governing = (at = root, path = "src/a.ts") =>
  governingDocumentsFor(readGoverningIndex(at, { paths: [path] })!, path);

/** What a checkout that never kept anything answers. */
async function fresh() {
  const elsewhere = await mkdtemp(join(tmpdir(), "lervo-link-web-fresh-"));
  try {
    execFileSync("cp", ["-R", `${top}/.`, elsewhere]);
    const same = join(elsewhere, relative(top, root));
    await rm(join(same, ".lervo/state"), { recursive: true, force: true });
    const seen = await lookAt(same, new Date(Date.now() + 60_000));
    return { findings: findings(seen), governing: governing(same) };
  } finally {
    await rm(elsewhere, { recursive: true, force: true });
  }
}
const expectFreshAnswers = async (seen: Awaited<ReturnType<typeof look>>) =>
  expect({ findings: findings(seen), governing: governing() }).toEqual(await fresh());

/** A checkout whose project is at its top, or in the folder `below` it. */
async function start(below = ""): Promise<void> {
  top = await mkdtemp(join(tmpdir(), "lervo-link-web-"));
  root = join(top, below);
  await mkdir(root, { recursive: true });
  execFileSync("git", ["-C", top, "init", "-q"]);
  await put(".gitignore", ".lervo/state/\n");
  await put("src/a.ts", "");
  await put(GUIDE, GUIDE_TEXT);
  await put(OTHER, "# Other\n\n[guide](guide.md)\n");
}

beforeEach(async () => {
  minutes = 0;
  files.during = null;
  await start();
});
afterEach(() => rm(top, { recursive: true, force: true }));

// Without a commit every look is at the whole checkout; after one, at what changed.
describe.each([
  ["of the whole checkout", false, ""],
  ["of what changed", true, ""],
  ["of what changed in a folder of its checkout", true, "projects/one"],
])("a look at the link web, %s", (_name, committed, below) => {
  beforeEach(async () => {
    if (below !== "") {
      await rm(top, { recursive: true });
      await start(below);
    }
    if (!committed) return;
    git("add", "-A");
    git("commit", "-qm", "one");
  });

  it("reads no document while none is written, also when it looks at every file again", async () => {
    const first = await look();
    expect(first.documents).toEqual([GUIDE, OTHER]);
    expect(first.web).toMatchObject({ documentCount: 2, linkCount: 3, brokenCount: 1 });
    expect(first.web.broken).toEqual([{ path: GUIDE, line: 5, target: "docs/gone.md" }]);
    const again = await look();
    expect({ ...again, web: findings(again) }).toEqual({ web: findings(first), documents: [] });
    if (committed) expect(again.web.observedAt).toBe(first.web.observedAt);
    const later = await look(120);
    expect(later.documents).toEqual([]);
    expect(findings(later)).toEqual(findings(first));
    expect(later.web.observedAt > first.web.observedAt).toBe(true);
  });

  it("reads only what each change wrote, and answers as a first look does", async () => {
    await look();
    const steps: [string, () => Promise<unknown>, string[]][] = [
      ["an edit", () => put(GUIDE, "# Guide\n\n[new](new.md)\n"), [GUIDE]],
      ["a new document", () => put("docs/new.md", "[guide](guide.md)\n"), ["docs/new.md"]],
      ["the same bytes again", () => put(GUIDE, "# Guide\n\n[new](new.md)\n"), [GUIDE]],
      ["a removal", () => rm(join(root, OTHER)), []],
      ["a file no document is", () => put("docs/gone.md.txt", ""), []],
      ["a return", () => put(OTHER, GUIDE_TEXT), [OTHER]],
      ["the missing target", () => put("docs/gone.md", "# Gone\n"), ["docs/gone.md"]],
      ["a link", () => symlink("guide.md", join(root, "docs/linked.md")), ["docs/linked.md"]],
      ["its target", () => put(GUIDE, "[x](x.md)\n"), [GUIDE, "docs/linked.md"]],
    ];
    for (const [name, step, documents] of steps) {
      await step();
      const seen = await look();
      expect({ name, documents: seen.documents }).toEqual({ name, documents });
      await expectFreshAnswers(seen);
      expect({ name, documents: (await look()).documents }).toEqual({ name, documents: [] });
    }
  });

  it("finds an edit of the same size whose modification time was put back", async () => {
    const time = new Date("2026-01-01T00:00:00Z");
    await utimes(join(root, GUIDE), time, time);
    await look();
    await put(GUIDE, GUIDE_TEXT.replace("(other.md)", "(OTHEr.md)"));
    await utimes(join(root, GUIDE), time, time);
    const seen = await look();
    expect(seen.documents).toEqual([GUIDE]);
    expect(seen.web.broken).toContainEqual({ path: GUIDE, line: 3, target: "docs/OTHEr.md" });
  });

  it("reads a document again that was written too recently for its stamp to vouch for", async () => {
    await lookAt(root, new Date());
    expect((await look()).documents).toEqual([GUIDE, OTHER]);
    expect((await look()).documents).toEqual([]);
  });

  it("takes no links another extractor version found", async () => {
    await look();
    change("UPDATE link_documents SET extractor_version = extractor_version - 1");
    await put(OTHER, "# Other\n");
    const seen = await look(120);
    expect(seen.documents).toEqual([GUIDE, OTHER]);
    await expectFreshAnswers(seen);
  });

  it("counts a missing back-link as the stored web has it", async () => {
    await put(OLD, "# ADR-0001: Old\n\nStatus: `accepted`\n");
    await put(NEW, amending(2));
    expect((await look()).web).toMatchObject({
      missingBacklinkCount: 1,
      missingBacklinks: [{ path: NEW, target: OLD }],
    });
  });

  it("gives the reason and no count when the store refuses, and the right one afterwards", async () => {
    await put(OLD, "# ADR-0001: Old\n\nStatus: `accepted`\n");
    await put(NEW, amending(2));
    const before = await look();
    change(
      "CREATE TRIGGER refused BEFORE INSERT ON documents BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    await put("docs/decisions/0003-newer.md", amending(3));
    expect(await failure()).toEqual({ failure: "refused" });
    change("DROP TRIGGER refused");
    const seen = await look();
    expect(seen.web.missingBacklinkCount).toBe(before.web.missingBacklinkCount + 1);
    await expectFreshAnswers(seen);
  });

  // Bora's scene on the files this store replaced: one was saved, the other not (pli_dee6a1f8).
  it("answers for a document that was put back after a look that could not store it", async () => {
    await look();
    await look();
    change(
      "CREATE TRIGGER refused BEFORE INSERT ON link_documents BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    await put(GUIDE, "# Guide\n\n[lost](lost.md)\n");
    expect(await failure()).toEqual({ failure: "refused" });
    expect(governing()).toEqual([GUIDE]);
    change("DROP TRIGGER refused");
    await put(GUIDE, GUIDE_TEXT);
    await expectFreshAnswers(await look());
  });

  // Orin's scenes: the document of one look is written while it runs, and put back.
  const OTHER_TEXT = "# Guide\n\n[lost](lost.md)\n\n`src/b.ts`\n";
  const write = () => put(GUIDE, OTHER_TEXT);
  const putBack = () => put(GUIDE, GUIDE_TEXT);
  it.each([
    ["is put back before the next look", { before: write }, putBack],
    ["is put back during the same look", { before: write, after: putBack }, null],
    ["is removed and put back later", { before: () => rm(join(root, GUIDE)) }, putBack],
    ["stays as written", { before: write }, null],
  ])("answers for the files when a document written meanwhile %s", async (_name, step, after) => {
    await look();
    // The look has a reason to read the document: its text differs from the committed one.
    await put(GUIDE, `${GUIDE_TEXT}\nMore.\n`);
    files.during = { path: join(root, GUIDE), ...step };
    await lookAt(root, new Date());
    files.during = null;
    await after?.();
    await expectFreshAnswers(await look());
  });

  it("says why the record folders are not known", async () => {
    expect((await look()).web).not.toHaveProperty("recordRootsUnread");
    await put(REPOSITORY_KNOWLEDGE_POLICY_PATH, "schemaVersion: [\n");
    expect((await look()).web.recordRootsUnread).toEqual(expect.any(String));
    await rm(join(root, REPOSITORY_KNOWLEDGE_POLICY_PATH));
    expect((await look()).web).not.toHaveProperty("recordRootsUnread");
  });
});

describe("a look at every file", () => {
  beforeEach(() => {
    git("add", "-A");
    git("commit", "-qm", "one");
  });

  it("comes within the hour, and finds an edit Git was told not to name", async () => {
    await look();
    git("update-index", "--assume-unchanged", GUIDE);
    await put(GUIDE, "# Guide\n");
    expect((await look()).web.brokenCount).toBe(1);
    const whole = await look(60);
    expect(whole.documents).toEqual([GUIDE]);
    expect(whole.web.brokenCount).toBe(0);
  });

  it("comes at once when the clock was put back", async () => {
    await look(120);
    git("update-index", "--assume-unchanged", GUIDE);
    await put(GUIDE, "# Guide\n");
    expect((await look(-120)).web.brokenCount).toBe(0);
  });

  it("removes the files an earlier release answered from", async () => {
    const superseded = [".lervo/state/link-web.json", ".lervo/state/governing-index.json"];
    for (const path of superseded) await put(path, "{}\n");
    await look();
    expect(superseded.filter((path) => existsSync(join(root, path)))).toEqual([]);
  });

  // Orin's scenes on #2811: each made the look throw, or fail until the store was deleted.
  it("leaves a folder that has the name of such a file, and answers", async () => {
    const kept = [".lervo/state/link-web.json/a", ".lervo/state/governing-index.json/a"];
    for (const path of kept) await put(path, "");
    await expectFreshAnswers(await look());
    expect(kept.filter((path) => existsSync(join(root, path)))).toEqual(kept);
  });

  it.each(["x", "null", "{}"])("comes when the basis of the answers reads %s", async (value) => {
    await look();
    git("update-index", "--assume-unchanged", GUIDE);
    await put(GUIDE, "# Guide\n");
    change(`UPDATE meta SET value = '${value}' WHERE key = 'derivedBasis'`);
    expect((await look()).web.brokenCount).toBe(0);
  });

  it("fails with a reason where no store can be opened", async () => {
    await mkdir(store(), { recursive: true });
    expect(await failure()).toEqual({ failure: expect.any(String) });
  });
});
