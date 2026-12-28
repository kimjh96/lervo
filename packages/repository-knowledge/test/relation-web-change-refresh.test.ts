import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openSqliteDatabase, SQLITE_BUSY_TIMEOUT_MS } from "@lervo/sqlite-connection";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";

// Counts the whole refreshes and the Markdown files read, so a scene can say which way it took.
const seen = vi.hoisted(() => ({
  whole: 0,
  read: [] as string[],
  /** Runs before the next Markdown file read. */
  onRead: null as (() => void) | null,
  /** Runs inside `git status`, after it read the commit's name and before it compared with HEAD. */
  withinStatus: null as (() => void) | null,
  /** Runs as soon as Git has said what the checkout holds, before anything else is read. */
  onListed: null as (() => void) | null,
}));
vi.mock("../src/relation-web-refresh.js", async (original) => {
  const real = await original<typeof import("../src/relation-web-refresh.js")>();
  const refreshRelationWeb: typeof real.refreshRelationWeb = (...args) => {
    seen.whole += 1;
    return real.refreshRelationWeb(...args);
  };
  return { ...real, refreshRelationWeb };
});
vi.mock("@lervo/bounded-process", async (original) => {
  const real = await original<typeof import("@lervo/bounded-process")>();
  const run = promisify(real.execFile);
  const COMMIT_NAME = /# branch\.oid [0-9a-f]+/u;
  const answered = async (file: string, args: string[], options: object) => {
    const answer = await run(file, args, options);
    if (args.includes("status")) {
      const move = seen.withinStatus;
      seen.withinStatus = null;
      if (move !== null) {
        const named = COMMIT_NAME.exec(answer.stdout)![0];
        move();
        const compared = await run(file, args, options);
        return { ...compared, stdout: compared.stdout.replace(COMMIT_NAME, named) };
      }
      seen.onListed?.();
      seen.onListed = null;
    }
    return answer;
  };
  const execFile = Object.assign(real.execFile.bind(null), { [promisify.custom]: answered });
  return { ...real, execFile };
});
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const readFile = async (path: string, ...rest: unknown[]) => {
    if (String(path).endsWith(".md")) {
      seen.read.push(String(path));
      const run = seen.onRead;
      seen.onRead = null;
      run?.();
    }
    return (real.readFile as (...args: unknown[]) => Promise<unknown>)(path, ...rest);
  };
  return { ...real, readFile, default: { ...real, readFile } };
});

const { documentFreshnessSuspicionsFor } = await import("../src/document-freshness-suspicion.js");
const { documentFreshnessSummaryNotice } =
  await import("../src/document-freshness-summary-notice.js");
const { previousHeaderExtractions } = await import("../src/document-freshness-previous-headers.js");
const { gitDocumentLifecyclePort } = await import("../src/document-lifecycle-git.js");
const { refreshRelationWebOfChange } = await import("../src/relation-web-change-refresh.js");
const { buildRepositoryRelationWeb } = await import("../src/relation-web-refresh.js");
const {
  readRelationWebLifecycle,
  readRelationWebRevision,
  readRelationWebStore,
  RELATION_WEB_STATE_PATH,
  writeRelationWebStore,
} = await import("../src/relation-web-store.js");
const { stableId } = await import("../src/integrity.js");
const { createDocumentMoveLineage } = await import("../src/source-lineage.js");
type Documents = import("../src/relation-web.js").RelationWebDocuments;
type Web = import("../src/relation-web.js").RelationWeb;

const PROJECT_ID = "prj_webchange";
const MINIMUM_AREAS = 2;
const NUMBERS = ["0001", "0002", "0003", "0004", "0005", "0006"];
const DECISIONS = [
  ...NUMBERS.map((number) => `docs/decisions/${number}-one.md`),
  "docs/decisions/0003-twin.md",
];
const DOCUMENTS = [
  "README.md",
  "AGENTS.md",
  "docs/guide.md",
  "docs/specs/runtime.md",
  "docs/specs/store.md",
  "docs/product/vision.md",
  "docs/roadmap/v0.md",
  ...DECISIONS,
];
const CODE = [
  "packages/hub/src/server.ts",
  "packages/hub/src/deep/route.ts",
  "packages/core/src/a.ts",
  "packages/core/src/b.ts",
  "src/main.ts",
];
const MANIFESTS = ["packages/hub/package.json", "packages/core/package.json"];

/** A repeatable stream of choices, so a failing round can be run again. */
function choices(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const one = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
  const some = <T>(items: readonly T[], share: number): T[] => items.filter(() => next() < share);
  return { next, one, some };
}
type Choices = ReturnType<typeof choices>;

function documentText(path: string, pick: Choices): string {
  const lines: string[] = [];
  const number = /(\d{4})-/u.exec(path)?.[1];
  if (number === undefined) {
    if (pick.next() < 0.2) lines.push("---", "status: historical", "---", "");
    lines.push(`# ${path}`, "");
  } else {
    lines.push(`# ADR-${number}: ${pick.one(["One", "Two"])}`, "", "Status: `accepted`");
    for (const field of pick.some(["Amends", "Supersedes", "Superseded by"], 0.3))
      lines.push(`${field}: ADR-${pick.one(NUMBERS)}`);
    lines.push("");
  }
  for (const target of pick.some([...DOCUMENTS, "docs/new.md"], 0.2))
    lines.push(`See [it](${relative(dirname(path), target)}).`);
  for (const target of pick.some([...CODE, "packages/hub/", "packages/core/src/"], 0.2))
    lines.push(`Runs \`${target}\`.`);
  for (const name of pick.some(["`@lervo/hub`", "`@lervo/core`"], 0.2)) lines.push(`Uses ${name}.`);
  for (const name of pick.some(NUMBERS, 0.15)) lines.push(`Follows ADR-${name}.`);
  return `${lines.join("\n")}\n`;
}

describe("a relation web refreshed from what changed", () => {
  let root: string;
  let git: (...args: string[]) => string;
  const store = () => resolve(root, RELATION_WEB_STATE_PATH);
  const write = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  };
  const manifest = (path: string, name = `@lervo/${path.split("/")[1]}`) =>
    write(path, `${JSON.stringify({ name })}\n`);

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "lervo-web-change-"));
    git = (...args) =>
      execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Someone");
    git("config", "user.email", "someone@example.com");
    await applyInitPlan(await createInitPlan({ root, projectId: PROJECT_ID }));
    for (const path of CODE) await write(path, "export {};\n");
    for (const path of MANIFESTS) await manifest(path);
  });
  afterEach(async () => {
    seen.onRead = null;
    seen.onListed = null;
    await rm(root, { recursive: true, force: true });
  });

  async function start(seed = 1) {
    const pick = choices(seed);
    for (const path of DOCUMENTS) await write(path, documentText(path, pick));
    git("add", "-A");
    git("commit", "-q", "-m", "start");
    await refresh([]);
    return pick;
  }

  /** Makes every document below `scopePath` historical by the document layout. */
  async function archive(scopePath: string) {
    const path = ".lervo/knowledge/document-layout.yaml";
    const layout = parse(await readFile(resolve(root, path), "utf8")) as {
      documentPolicy: { capacity: { overrides: object[] } };
    };
    const limits = { maxDirectDocuments: 128, maxDocumentBearingChildDirectories: 32 };
    layout.documentPolicy.capacity.overrides.push({ scopePath, role: "archive", ...limits });
    await write(path, stringify(layout));
  }

  /** Changes the stored web as another process would. */
  function rewriteStore(...statements: string[]) {
    const database = openSqliteDatabase(store(), { busyTimeoutMs: SQLITE_BUSY_TIMEOUT_MS });
    try {
      for (const statement of statements) database.exec(statement);
    } finally {
      database.close();
    }
  }

  async function refresh(authored: readonly string[]) {
    const exists = (path: string) => existsSync(resolve(root, path));
    const change = {
      changedPaths: authored.filter(exists),
      deletedPaths: authored.filter((path) => !exists(path)),
    };
    seen.whole = 0;
    seen.read = [];
    const result = await refreshRelationWebOfChange(root, { now: new Date(), change });
    const read = [...new Set(seen.read.map((path) => relative(root, path)))].sort();
    if ("failure" in result) throw new Error(result.failure);
    return { ...result, change, whole: seen.whole > 0, read };
  }

  function tables(path: string): Record<string, string[]> {
    const database = openSqliteDatabase(path, {
      readOnly: true,
      busyTimeoutMs: SQLITE_BUSY_TIMEOUT_MS,
    });
    const all = (sql: string) =>
      database
        .prepare(sql)
        .all()
        .map((row) => JSON.stringify(Object.values(row as object)))
        .sort();
    try {
      return {
        documents: all("SELECT path, content_hash, adr, status, role, historical FROM documents"),
        edges: all(
          "SELECT source_document, kind, from_node, to_node, line, strength, part FROM edges",
        ),
        files: all("SELECT path FROM tracked_files"),
        packages: all("SELECT name, directory FROM packages"),
        lineage: all("SELECT kind, from_path, to_path, record FROM lineage"),
        revision: all("SELECT value FROM meta WHERE key = 'observedRevision'"),
      };
    } finally {
      database.close();
    }
  }

  /** The tables of a web built from the checkout alone, with nothing stored to start from. */
  async function builtAlone() {
    const aside = `${store()}.aside`;
    const alone = join(dirname(store()), "alone.sqlite");
    await rename(store(), aside);
    try {
      const { web } = await buildRepositoryRelationWeb(root, { commands: [] });
      writeRelationWebStore(alone, web, new Date().toISOString(), "keep");
      return tables(alone);
    } finally {
      await rename(aside, store());
      for (const name of readdirSync(dirname(alone)))
        if (name.startsWith("alone.sqlite")) await rm(join(dirname(alone), name));
    }
  }

  const living = (web: Documents) => (path: string) =>
    web.documents.has(path) &&
    !path.startsWith("docs/decisions/") &&
    !web.documents.get(path)!.historical;

  /** What a turn end says of the change on `web`, and how the summary set moved. */
  async function judged(
    web: Web,
    summaries: { before: Documents; after: Documents } | null,
    change: { changedPaths: string[]; deletedPaths: string[] },
    base: string,
  ) {
    const previousExtractions = await previousHeaderExtractions(
      gitDocumentLifecyclePort(root),
      web,
      base,
      change.changedPaths,
    );
    const { suspicions } = documentFreshnessSuspicionsFor({
      web,
      change: { ...change, previousExtractions },
      kindOf: (path) => (living(web)(path) ? "living" : "record"),
      summaryMinimumAreas: MINIMUM_AREAS,
    });
    return {
      suspicions,
      notice: documentFreshnessSummaryNotice(summaries, living, MINIMUM_AREAS),
    };
  }

  const steps: ((pick: Choices) => Promise<string[]>)[] = [
    ...Array.from({ length: 4 }, () => async (pick: Choices) => {
      const path = pick.one(DOCUMENTS);
      await rm(resolve(root, path), { force: true });
      await write(path, documentText(path, pick));
      return [path];
    }),
    async (pick) => {
      const path = pick.one([...DOCUMENTS, ...CODE]);
      await rm(resolve(root, path), { force: true });
      return [path];
    },
    async (pick) => {
      const path = pick.one([...CODE, "src/new.ts"]);
      await write(path, `export const value = ${pick.next()};\n`);
      return [path];
    },
    async (pick) => {
      const from = pick.one(DOCUMENTS);
      if (!existsSync(resolve(root, from))) return [];
      await rename(resolve(root, from), resolve(root, "docs/new.md"));
      return [from, "docs/new.md"];
    },
    async (pick) => {
      // A linked document changes with its target, whose own path is no document.
      await write("notes.txt", documentText("docs/linked.md", pick));
      if (!existsSync(resolve(root, "docs/linked.md")))
        await symlink("../notes.txt", resolve(root, "docs/linked.md"));
      return ["docs/linked.md", "notes.txt"];
    },
    async (pick) => {
      const path = pick.one([...DOCUMENTS, ...CODE]);
      git("rm", "-q", "--cached", "--ignore-unmatch", "--", path);
      return [path];
    },
    async (pick) => {
      const path = pick.one(MANIFESTS);
      await manifest(path, pick.one(["@lervo/hub", "@lervo/core", "@lervo/renamed"]));
      return [path];
    },
    async (pick) => {
      await write(".gitignore", pick.one(["", "docs/new.md\n", "src/new.ts\n"]));
      return [".gitignore"];
    },
    async () => {
      git("add", "-A");
      git("commit", "-q", "--allow-empty", "-m", "round");
      return [];
    },
    async () => {
      git("reset", "-q", "--hard");
      return [];
    },
    async (pick) => {
      git("add", "-A");
      git("commit", "-q", "--allow-empty", "-m", "round");
      git("checkout", "-q", "-B", "other", `HEAD~${pick.one([0, 1])}`);
      return [];
    },
    async () => {
      // Another release stores a web without saying what it was built from.
      const web = readRelationWebStore(store())!;
      writeRelationWebStore(store(), web, new Date(0).toISOString(), "keep");
      return [];
    },
  ];

  it.each([1, 2, 3])(
    "holds what the whole build holds, and judges as it does, after any changes (seed %i)",
    async (seed) => {
      const pick = await start(seed);
      let partial = 0;
      let suspected = 0;
      for (let round = 0; round < 25; round += 1) {
        const at = `seed ${seed}, round ${round}`;
        const base = git("rev-parse", "HEAD");
        const before = readRelationWebStore(store())!;
        const touched: string[] = [];
        for (let count = 1 + Math.floor(pick.next() * 3); count > 0; count -= 1)
          touched.push(...(await pick.one(steps)(pick)));
        const authored = [...new Set([...touched, ...pick.some([...DOCUMENTS, ...CODE], 0.05)])];
        const part = await refresh(authored);
        if (!part.whole) partial += 1;
        expect(tables(store()), at).toEqual(await builtAlone());
        const whole = readRelationWebStore(store())!;
        const judgment = await judged(whole, { before, after: whole }, part.change, base);
        expect(await judged(part.web, part.summaries, part.change, base), at).toEqual(judgment);
        if (judgment.suspicions.length > 0) suspected += 1;
      }
      // Otherwise the rounds compared the whole build with itself, or nothing with nothing.
      expect(partial).toBeGreaterThan(10);
      expect(suspected).toBeGreaterThan(5);
    },
    120_000,
  );

  /**
   * Commits everything and refreshes a minute later, twice: the first refresh saw every file in the
   * instant it was written, so it trusts none of them.
   */
  async function settle() {
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", "settled");
    vi.setSystemTime(Date.now() + 60_000);
    await refresh([]);
    return refresh([]);
  }

  describe("once the files are older than the last refresh", () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
    afterEach(() => vi.useRealTimers());

    it("reads only the changed document, and finds it again after a commit and a revert", async () => {
      await start();
      expect(await settle()).toMatchObject({ whole: false, read: [] });
      await write("docs/guide.md", "# Guide\n\nRuns `src/main.ts`.\n");
      expect(await refresh(["docs/guide.md"])).toMatchObject({
        whole: false,
        read: ["docs/guide.md"],
      });
      git("checkout", "-q", "--", "docs/guide.md");
      expect(await refresh([])).toMatchObject({ whole: false, read: ["docs/guide.md"] });
      expect(tables(store())).toEqual(await builtAlone());
    });

    it("reads a linked document again when only the file it names changed", async () => {
      await start();
      await write(".gitignore", "notes.txt\n");
      await write("notes.txt", "# Linked\n");
      await symlink("../notes.txt", resolve(root, "docs/linked.md"));
      expect(await settle()).toMatchObject({ whole: false, read: [] });
      await write("notes.txt", "# Linked\n\nRuns `src/main.ts`.\n");
      expect(await refresh([])).toMatchObject({ whole: false, read: ["docs/linked.md"] });
      expect(tables(store())).toEqual(await builtAlone());
    });

    it("finds a document again that was away when its turn to be read came", async () => {
      await start();
      await settle();
      await write("docs/guide.md", "# Guide\n");
      git("commit", "-q", "-a", "-m", "guide");
      seen.onListed = () => rmSync(resolve(root, "docs/guide.md"));
      expect(await refresh([])).toMatchObject({ whole: false, read: [] });
      git("checkout", "-q", "--", "docs/guide.md");
      expect(await refresh([])).toMatchObject({ whole: false, read: ["docs/guide.md"] });
      expect(tables(store())).toEqual(await builtAlone());
    });

    it("reads a document again that was edited while it was read, and then put back", async () => {
      await start();
      await settle();
      await write("docs/guide.md", "# Guide\n");
      git("commit", "-q", "-a", "-m", "guide");
      // Git named the path for the commit only, so nothing else says the text was another one.
      seen.onRead = () => writeFileSync(resolve(root, "docs/guide.md"), "# Other\n");
      expect(await refresh([])).toMatchObject({ whole: false, read: ["docs/guide.md"] });
      git("checkout", "-q", "--", "docs/guide.md");
      expect(await refresh([])).toMatchObject({ whole: false, read: ["docs/guide.md"] });
      expect(tables(store())).toEqual(await builtAlone());
    });
  });

  it.each<[string, () => Promise<void> | void]>([
    [
      "another release stored the web since",
      () => {
        const web = readRelationWebStore(store())!;
        writeRelationWebStore(store(), web, new Date(0).toISOString(), "keep");
      },
    ],
    [
      "a release that keeps no basis stored a web on the same commit",
      () =>
        rewriteStore(
          "DELETE FROM documents WHERE path = 'README.md'",
          "UPDATE meta SET value = '1970-01-01T00:00:00.000Z' WHERE key = 'builtAt'",
        ),
    ],
    [
      "another extractor version read the documents",
      () =>
        rewriteStore(
          "UPDATE meta SET value = replace(value, '\"extractorVersion\":', '\"extractorVersion\":9') WHERE key = 'changeBasis'",
          "DELETE FROM documents WHERE path = 'README.md'",
        ),
    ],
    ["the document layout changed", () => archive("docs/specs")],
    ["a manifest names another package", () => manifest(MANIFESTS[0]!, "@lervo/renamed")],
    ["a manifest went", () => rm(resolve(root, MANIFESTS[0]!))],
    [
      "the stored commit is gone",
      () => {
        git("checkout", "-q", "--orphan", "fresh");
        git("commit", "-q", "-m", "fresh");
        git("branch", "-q", "-D", "main");
        git("reflog", "expire", "--expire=now", "--all");
        git("gc", "-q", "--prune=now");
      },
    ],
    [
      "more changed than a list of paths may hold",
      async () => {
        await Promise.all(
          Array.from({ length: 1_001 }, (_, index) => write(`many/${index}.txt`, "x\n")),
        );
      },
    ],
  ])("looks at the whole checkout when %s", async (_, change) => {
    await start();
    expect((await refresh([])).whole).toBe(false);
    await change();
    expect((await refresh([])).whole).toBe(true);
    expect(tables(store())).toEqual(await builtAlone());
  });

  describe("when Git moves the checkout while it is read", () => {
    const REMOVED = ["docs/specs/store.md", CODE[0]!];

    /** `other` lacks a document and a code file of `main`, and names its package `hub`. */
    async function branches(hub: string) {
      await start();
      git("checkout", "-q", "-b", "other");
      git("rm", "-q", "--", ...REMOVED);
      await manifest(MANIFESTS[0]!, hub);
      git("commit", "-q", "-a", "-m", "other");
      git("checkout", "-q", "main");
      await refresh([]);
      await refresh([]);
    }
    const away = () => void git("checkout", "-q", "other");
    const back = () => void git("checkout", "-q", "main");

    it("trusts no read during which only the index moved", async () => {
      await branches("@lervo/hub");
      const unlist = () => void git("rm", "-q", "--cached", "--", ...REMOVED);
      const list = () => void git("read-tree", "HEAD");
      await rm(store());
      seen.onListed = unlist;
      seen.onRead = list;
      expect((await refresh([])).whole).toBe(true);
      expect(readRelationWebRevision(store())).toBeNull();
      await refresh([]);
      for (const path of REMOVED) await write(path, "# Edited\n");
      expect((await refresh(REMOVED)).whole).toBe(false);
      git("checkout", "-q", "--", ...REMOVED);
      await write("docs/guide.md", "# Guide\n");
      seen.onListed = unlist;
      seen.onRead = list;
      expect((await refresh(["docs/guide.md"])).whole).toBe(true);
      await refresh([]);
      expect(tables(store())).toEqual(await builtAlone());
    });

    const COMMIT = (to: string) => void git("update-ref", "HEAD", to);
    const SWITCH = (to: string) => {
      git("branch", "next", to);
      git("symbolic-ref", "HEAD", "refs/heads/next");
    };
    it.each([
      ["commit", "a log", COMMIT],
      ["switch", "a log", SWITCH],
      ["commit", "no log", COMMIT],
      ["switch", "no log", SWITCH],
    ])("trusts no answer of Git a %s ended in, with %s of HEAD", async (_what, log, move) => {
      await start();
      if (log === "no log") {
        git("config", "core.logAllRefUpdates", "false");
        await rm(join(root, ".git/logs/HEAD"));
      }
      const first = git("rev-parse", "HEAD");
      await write("docs/guide.md", "# Guide\n\nRuns `src/main.ts`.\n");
      git("add", "-A");
      expect((await refresh(["docs/guide.md"])).whole).toBe(false);
      // `git commit` wrote the index before its hooks ran, and moves the branch only now.
      const next = git("commit-tree", "-p", first, "-m", "next", git("write-tree"));
      seen.withinStatus = () => move(next);
      expect((await refresh(["docs/guide.md"])).whole).toBe(true);
      git("checkout", "-q", "-b", "back", first);
      await refresh([]);
      expect(tables(store())).toEqual(await builtAlone());
    });

    it("refreshes a linked worktree from the change, and notices its own index", async () => {
      await start();
      const main = root;
      const linked = await mkdtemp(join(tmpdir(), "lervo-web-linked-"));
      try {
        git("worktree", "add", "-q", "-b", "linked", linked);
        root = linked;
        expect((await refresh([])).whole).toBe(true);
        await write("docs/guide.md", "# Guide\n\nRuns `src/main.ts`.\n");
        expect((await refresh(["docs/guide.md"])).whole).toBe(false);
        expect(tables(store())).toEqual(await builtAlone());
        seen.onListed = () => void git("read-tree", "HEAD");
        expect((await refresh(["docs/guide.md"])).whole).toBe(true);
      } finally {
        root = main;
        await rm(linked, { recursive: true, force: true });
      }
    });

    it.each(["after", "during"])("trusts no whole read, taken back %s it", async (when) => {
      await branches("@lervo/other");
      await rm(store());
      seen.onListed = away;
      if (when === "during") seen.onRead = back;
      expect((await refresh([])).whole).toBe(true);
      if (when === "after") back();
      // A reader that asks for the web of `main` must not take this one for it.
      expect(readRelationWebRevision(store())).toBeNull();
      expect((await refresh([])).whole).toBe(true);
      expect(tables(store())).toEqual(await builtAlone());
      expect((await refresh([])).whole).toBe(false);
    });

    it.each(["after", "during"])("stores no part of it, taken back %s it", async (when) => {
      // Another package name would ask for a whole refresh by itself.
      await branches("@lervo/hub");
      // The next refresh asks Git about these again, and finds them gone from the other branch.
      for (const path of REMOVED) await write(path, "# Edited\n");
      expect((await refresh(REMOVED)).whole).toBe(false);
      git("checkout", "-q", "--", ...REMOVED);
      await write("docs/guide.md", "# Guide\n");
      seen.onListed = away;
      if (when === "during") seen.onRead = back;
      expect((await refresh(["docs/guide.md"])).whole).toBe(true);
      if (when === "after") back();
      await refresh([]);
      expect(tables(store())).toEqual(await builtAlone());
    });
  });

  it.each(["whole", "partial"])(
    "looks again at a manifest that named another package during a %s read",
    async (way) => {
      await start();
      await refresh([]);
      const [path] = MANIFESTS as [string];
      if (way === "whole") await rm(store());
      else {
        await manifest(path, "@lervo/renamed");
        git("commit", "-q", "-a", "-m", "renamed");
      }
      // The partial read finds the name the stored web has, so it has no reason to look at more.
      const name = way === "whole" ? "@lervo/passing" : "@lervo/hub";
      seen.onListed = () => writeFileSync(resolve(root, path), `${JSON.stringify({ name })}\n`);
      expect((await refresh([])).whole).toBe(way === "whole");
      git("checkout", "-q", "--", path);
      expect((await refresh([])).whole).toBe(true);
      expect(tables(store())).toEqual(await builtAlone());
    },
  );

  it("stores a lineage record that came and went, from the change", async () => {
    await start();
    const record = createDocumentMoveLineage({
      projectId: PROJECT_ID,
      operationId: `kdocop_${"1".repeat(24)}`,
      fromPath: "docs/old.md",
      toPath: "docs/guide.md",
      identityPath: "docs/old.md",
      sourceId: stableId("src", { projectId: PROJECT_ID, path: "docs/old.md" }),
      sourceContentHash: `sha256:${"a".repeat(64)}`,
      sourceUnitIds: ["unit"],
    });
    await write(record.file, record.content);
    expect((await refresh([record.file])).whole).toBe(false);
    expect(tables(store()).lineage).toHaveLength(1);
    expect(tables(store())).toEqual(await builtAlone());
    await rm(resolve(root, record.file));
    expect((await refresh([record.file])).whole).toBe(false);
    expect(tables(store()).lineage).toEqual([]);
  });

  it("drops the lifecycle row of a removed document only", async () => {
    await start();
    for (const path of ["README.md", "docs/guide.md"])
      rewriteStore(`INSERT INTO lifecycle VALUES ('${path}', 'current', '[]', NULL, NULL, '[]')`);
    await rm(resolve(root, "docs/guide.md"));
    await write("README.md", "# Edited\n");
    expect((await refresh(["docs/guide.md", "README.md"])).whole).toBe(false);
    expect(readRelationWebLifecycle(store()).map(({ path }) => path)).toEqual(["README.md"]);
  });

  it("lists what an uncommitted ignore rule hides and shows, from the change", async () => {
    await start();
    await write("docs/new.md", "# New\n\nRuns `src/main.ts`.\n");
    expect((await refresh(["docs/new.md"])).whole).toBe(false);
    for (const [rules, listed] of [
      ["new.md\n", false],
      ["other.md\n", true],
    ] as const) {
      await write("docs/.gitignore", rules);
      expect((await refresh(["docs/.gitignore"])).whole).toBe(false);
      expect(readRelationWebStore(store())!.documents.has("docs/new.md")).toBe(listed);
      expect(tables(store())).toEqual(await builtAlone());
    }
    await write(".gitattributes", "*.md text\n");
    expect((await refresh([".gitattributes"])).whole).toBe(false);
    expect((await refresh([])).whole).toBe(false);
    expect(tables(store())).toEqual(await builtAlone());
  });

  it("does not list a removed untracked file that is back only while it is read", async () => {
    await start();
    const passing = "src/passing.ts";
    await write(passing, "export {};\n");
    expect((await refresh([passing])).whole).toBe(false);
    await rm(resolve(root, passing));
    // Git has just said that the file is gone, and names it no more once it is gone again.
    seen.onListed = () => writeFileSync(resolve(root, passing), "export {};\n");
    expect((await refresh([passing])).whole).toBe(false);
    await rm(resolve(root, passing));
    expect((await refresh([])).whole).toBe(false);
    expect(tables(store())).toEqual(await builtAlone());
  });

  it("does not add its part to a web another process stored meanwhile", async () => {
    await start();
    await write("docs/guide.md", "# Guide\n\nRuns `src/main.ts`.\n");
    seen.onRead = () => {
      // The other process ends here, on a web that holds one document less.
      const web = readRelationWebStore(store())!;
      const documents = new Map([...web.documents].filter(([path]) => path !== "README.md"));
      writeRelationWebStore(store(), { ...web, documents }, new Date(0).toISOString(), "keep");
    };
    expect((await refresh(["docs/guide.md"])).whole).toBe(true);
    expect(tables(store())).toEqual(await builtAlone());
  });

  it("says why, and keeps the stored web, when a changed document cannot be read", async () => {
    await start();
    const before = tables(store());
    await write("docs/guide.md", "# Guide\n");
    seen.onRead = () => {
      throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    };
    const change = { changedPaths: ["docs/guide.md"], deletedPaths: [] };
    seen.whole = 0;
    // The next read would work, so a second way to the web would hide that this one failed.
    expect(await refreshRelationWebOfChange(root, { now: new Date(), change })).toEqual({
      failure: "EACCES",
    });
    expect(seen.whole).toBe(0);
    expect(tables(store())).toEqual(before);
  });

  it("writes nothing once its deadline passed while it read", async () => {
    await start();
    const before = tables(store());
    await write("docs/guide.md", "# Guide\n");
    vi.useFakeTimers({ toFake: ["performance"] });
    try {
      seen.onRead = () => void vi.advanceTimersByTime(2_000);
      const input = { now: new Date(), deadlineAt: performance.now() + 1_000 };
      const change = { changedPaths: ["docs/guide.md"], deletedPaths: [] };
      await expect(refreshRelationWebOfChange(root, { ...input, change })).rejects.toThrow(
        "deadline_exceeded",
      );
    } finally {
      vi.useRealTimers();
    }
    expect(tables(store())).toEqual(before);
  });

  it("does not take a number two documents carry for the one a new header names", async () => {
    await start();
    for (const path of DOCUMENTS) {
      const number = /(\d{4})-/u.exec(path)?.[1];
      await write(path, number === undefined ? `# ${path}\n` : `# ADR-${number}: One\n`);
    }
    await write("docs/guide.md", "# Guide\n\nStatus: `accepted`\nAmends: ADR-0003\n");
    await write("docs/specs/store.md", "# Store\n\nFollows [it](../decisions/0003-one.md).\n");
    await refresh([]);
    git("add", "-A");
    git("commit", "-q", "-m", "guide");
    // The header names one of the two by its path, so only that one is looked up.
    const amending = "docs/decisions/0005-one.md";
    await write(amending, "# ADR-0005: One\n\nStatus: `accepted`\nAmends: [one](0003-one.md)\n");
    const part = await refresh([amending]);
    expect(part.whole).toBe(false);
    const whole = readRelationWebStore(store())!;
    const judgment = await judged(whole, null, part.change, "HEAD");
    expect(judgment.suspicions).toMatchObject([{ documentPath: "docs/specs/store.md" }]);
    expect(await judged(part.web, null, part.change, "HEAD")).toEqual(judgment);
  });
});
