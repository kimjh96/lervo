// ADR-1152: which paths history ever held is read once, kept, and undecided until it is read.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { OWNER_ONLY_FILE_MODE } from "@lervo/sqlite-connection";
import { afterEach, describe, expect, it, vi } from "vitest";

import { referenceTargetHistory } from "../src/document-freshness-reference-history.js";
import { openPathHistoryStore } from "../src/document-path-history-store.js";
import { observeDocumentFreshnessFindings } from "../src/index.js";

const shallow = vi.hoisted(() => ({ askedBeforeTheCut: 0 }));
vi.mock("../src/document-code-name-history.js", async (original) => {
  const real = await original<typeof import("../src/document-code-name-history.js")>();
  return {
    ...real,
    shallowRepository: async (root: string) =>
      shallow.askedBeforeTheCut-- > 0 ? false : real.shallowRepository(root),
  };
});

const failing = vi.hoisted(() => ({ with: null as unknown, during: null as (() => void) | null }));
vi.mock("../src/document-freshness-resident-git.js", async (original) => {
  const real = await original<typeof import("../src/document-freshness-resident-git.js")>();
  return {
    ...real,
    residentGit: async (...call: Parameters<typeof real.residentGit>) => {
      if (failing.with !== null && call[1].includes("rev-list")) throw failing.with;
      if (failing.during !== null && call[1].includes("log")) {
        failing.during();
        failing.during = null;
      }
      return real.residentGit(...call);
    },
  };
});

/** Runs once, right before the store is asked which paths it holds. */
const between = vi.hoisted(() => ({ run: null as (() => void) | null }));
vi.mock("../src/document-path-history-store.js", async (original) => {
  const real = await original<typeof import("../src/document-path-history-store.js")>();
  return {
    ...real,
    openPathHistoryStore: (root: string) => {
      const store = real.openPathHistoryStore(root);
      const heldAt: typeof store.heldAt = (at, asked) => {
        const run = between.run;
        between.run = null;
        run?.();
        return store.heldAt(at, asked);
      };
      return { ...store, heldAt };
    },
  };
});

const KEPT = ".lervo/state/knowledge/freshness-suspicions/path-history.sqlite";
const NEVER = "fixtures/never.json";

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  failing.with = null;
  between.run = null;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A repository whose main line holds `commits` commits, the n-th of which adds `n/file.ts`. */
async function repository(commits: number) {
  const root = await mkdtemp(join(tmpdir(), "lervo-path-history-"));
  roots.push(root);
  const git = (args: string[], input?: string) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8", input }).trim();
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.name", "Someone"]);
  git(["config", "user.email", "someone@example.com"]);
  const stream = Array.from({ length: commits }, (_, index) => {
    const who = `committer Someone <someone@example.com> ${1_700_000_000 + index} +0000`;
    const gone = index === 0 ? "" : `D ${index - 1}/file.ts\n`;
    return `commit refs/heads/main\n${who}\ndata 1\nc\n${gone}M 100644 inline ${index}/file.ts\ndata 1\nx\n`;
  });
  git(["fast-import", "--quiet"], `${stream.join("\n")}\n`);
  git(["reset", "-q", "--hard"]);
  const head = () => git(["rev-parse", "HEAD"]);
  const commit = async (path: string, text = "x\n") => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), text);
    git(["add", "--", path]);
    git(["commit", "-q", "-m", "change"]);
    return head();
  };
  const ask = async (
    targets: string[],
    more: Partial<Parameters<typeof referenceTargetHistory>[0]> = {},
  ) => {
    const answer = await referenceTargetHistory({
      ...{ root, head: head(), assembledCommit: null, targets },
      ...more,
    });
    return {
      never: [...answer.neverTracked].sort(),
      undecided: [...answer.undecided].sort(),
      health: answer.health,
    };
  };
  /** The kept database, for a look or for a change that shows whether a reading used it. */
  const inKept = <T>(use: (database: DatabaseSync) => T): T => {
    const database = new DatabaseSync(resolve(root, KEPT));
    try {
      return use(database);
    } finally {
      database.close();
    }
  };
  const kept = () =>
    inKept((database) => ({
      ...(database.prepare('SELECT "commit" FROM read_to').get() as { commit: string | null }),
      paths: database
        .prepare("SELECT path FROM held_path ORDER BY path")
        .all()
        .map((row) => (row as { path: string }).path),
    }));
  return { root, git, head, commit, ask, kept, inKept };
}

const read = { status: "read", waitingDocuments: 0 };

describe("reading which paths history held", () => {
  it("goes on from what it kept, and reads only the commits after it", async () => {
    const r = await repository(3);
    expect(await r.ask(["0/file.ts", NEVER])).toEqual({
      ...{ never: [NEVER], undecided: [], health: read },
    });
    expect(r.kept()).toEqual({
      commit: r.head(),
      paths: ["0/file.ts", "1/file.ts", "2/file.ts"],
    });

    // Only a reading that begins at the kept commit still knows a path that no commit holds.
    r.inKept((database) => database.exec("INSERT INTO held_path VALUES ('kept/only.ts')"));
    const next = await r.commit("new.ts");
    expect((await r.ask(["0/file.ts", "kept/only.ts", "new.ts", NEVER])).never).toEqual([NEVER]);
    expect(r.kept().commit).toBe(next);
  });

  it("goes on in the next observation when its time ends, and keeps what it read", async () => {
    const r = await repository(450);
    // Every look at the clock is one second after the last.
    let clock = 0;
    vi.spyOn(Date, "now").mockImplementation(() => (clock += 1_000));
    const targets = ["10/file.ts", "300/file.ts", NEVER];
    const reading = { status: "reading", waitingDocuments: 0 };
    expect(await r.ask(targets, { readMilliseconds: 0 })).toEqual({
      ...{ never: [], undecided: [...targets], health: reading },
    });
    expect(await r.ask(targets, { readMilliseconds: 1_500 })).toEqual({
      ...{ never: [], undecided: ["300/file.ts", NEVER], health: reading },
    });
    expect(r.kept().paths).toHaveLength(200);
    expect(await r.ask(targets, { readMilliseconds: 10_000 })).toEqual({
      ...{ never: [NEVER], undecided: [], health: read },
    });
    expect(r.kept().paths).toHaveLength(450);
  });

  it("holds a path that only a merged branch had, also when it is merged later", async () => {
    const r = await repository(2);
    r.git(["checkout", "-q", "-b", "side"]);
    await r.commit("side/only.ts");
    r.git(["rm", "-q", "side/only.ts"]);
    r.git(["commit", "-q", "-m", "drop"]);
    r.git(["checkout", "-q", "main"]);
    await r.commit("main.ts");
    expect((await r.ask(["side/only.ts", "side"])).never).toEqual(["side", "side/only.ts"]);
    r.git(["merge", "-q", "--no-ff", "-m", "merge", "side"]);
    expect((await r.ask(["side/only.ts", "side", NEVER])).never).toEqual([NEVER]);
  });

  it("begins again when the kept commit is no part of the history", async () => {
    const r = await repository(2);
    const base = r.head();
    await r.commit("abandoned.ts");
    expect((await r.ask(["abandoned.ts"])).never).toEqual([]);
    r.git(["reset", "-q", "--hard", base]);
    await r.commit("other.ts");
    expect((await r.ask(["abandoned.ts", "other.ts"])).never).toEqual(["abandoned.ts"]);
    // A commit that Git holds no more is none either.
    r.inKept((database) =>
      database.exec(
        `INSERT INTO held_path VALUES ('ghost.ts'); UPDATE read_to SET "commit" = '${"0".repeat(40)}'`,
      ),
    );
    expect((await r.ask(["ghost.ts", "other.ts"])).never).toEqual(["ghost.ts"]);
  });

  it("keeps the repository's own commit, not the one Lervo assembled on it", async () => {
    const r = await repository(2);
    const own = r.head();
    const assembled = await r.commit("store/rule.md");
    const answer = await r.ask(["store/rule.md", NEVER], { assembledCommit: assembled });
    expect(answer).toEqual({ never: [NEVER], undecided: [], health: read });
    expect(r.kept()).toMatchObject({ commit: own, paths: ["0/file.ts", "1/file.ts"] });
  });

  it("keeps nothing of a history that a fetch cut while it was read", async () => {
    const r = await repository(3);
    await writeFile(resolve(r.root, ".git/shallow"), `${r.git(["rev-parse", "HEAD~1"])}\n`);
    shallow.askedBeforeTheCut = 1;
    expect(await r.ask(["0/file.ts", NEVER])).toEqual({
      ...{ never: [], undecided: [], health: { status: "shallow", waitingDocuments: 0 } },
    });
    await rm(resolve(r.root, ".git/shallow"));
    expect((await r.ask(["0/file.ts", NEVER])).never).toEqual([NEVER]);
  });

  it("decides nothing, and says why, when what it read cannot be kept", async () => {
    const r = await repository(2);
    await mkdir(resolve(r.root, KEPT), { recursive: true });
    const answer = await r.ask(["0/file.ts", NEVER]);
    expect(answer).toMatchObject({ never: [], undecided: ["0/file.ts", NEVER] });
    expect(answer.health).toMatchObject({
      status: "unavailable",
      detail: "sqlite_path_not_regular_file",
    });
  });

  it("reads anew what a damaged file, or one of another version, held", async () => {
    const r = await repository(2);
    await r.ask([NEVER]);
    r.inKept((database) =>
      database.exec("INSERT INTO held_path VALUES ('ghost.ts'); PRAGMA user_version = 7"),
    );
    expect((await r.ask(["0/file.ts", "ghost.ts"])).never).toEqual(["ghost.ts"]);
    await writeFile(resolve(r.root, KEPT), "no database at all".repeat(100));
    expect((await r.ask(["0/file.ts", NEVER])).never).toEqual([NEVER]);
    expect(r.kept()).toMatchObject({ commit: r.head(), paths: ["0/file.ts", "1/file.ts"] });
    expect((await stat(resolve(r.root, KEPT))).mode & 0o777).toBe(OWNER_ONLY_FILE_MODE);
  });

  it("adds nothing behind another process that moved the kept history on", async () => {
    const r = await repository(2);
    await r.ask([NEVER]);
    const store = openPathHistoryStore(r.root);
    try {
      expect(store.add("another commit", "a third", ["late.ts"])).toBe(false);
      expect(store.heldAt(r.head(), ["late.ts", "0/file.ts"])).toEqual(["0/file.ts"]);
      expect(store.heldAt("another commit", ["0/file.ts"])).toBeNull();
      expect(store.readTo()).toBe(r.head());
    } finally {
      store.close();
    }
  });

  it("decides nothing, and goes on, when another process moved the history before the question", async () => {
    const r = await repository(2);
    const targets = ["0/file.ts", NEVER];
    const moved = {
      ...{ never: [], undecided: targets },
      health: { status: "reading", waitingDocuments: 0 },
    };
    between.run = () => {
      const other = openPathHistoryStore(r.root);
      other.clear();
      other.close();
    };
    expect(await r.ask(targets)).toEqual(moved);
    expect(await r.ask(targets)).toEqual({ never: [NEVER], undecided: [], health: read });
    // One that keeps other commits' paths must not lend them to this history either.
    between.run = () =>
      r.inKept((database) =>
        database.exec(
          `INSERT INTO held_path VALUES ('${NEVER}'); UPDATE read_to SET "commit" = 'other'`,
        ),
      );
    expect(await r.ask(targets)).toEqual(moved);
  });

  it("says what kept the reading from its end, also when another process moved the history", async () => {
    const r = await repository(3);
    const targets = ["0/file.ts", NEVER];
    await r.ask(targets);
    const next = await r.commit("new.ts");
    const move = () =>
      r.inKept((database) => database.exec(`UPDATE read_to SET "commit" = 'other'`));
    failing.with = { killed: false, code: 128 };
    between.run = move;
    expect(await r.ask(targets)).toMatchObject({
      ...{ never: [], undecided: targets, health: { status: "unavailable", detail: "128" } },
    });
    failing.with = null;
    expect((await r.ask(targets)).never).toEqual([NEVER]);
    await r.commit("newer.ts");
    await writeFile(resolve(r.root, ".git/shallow"), `${next}\n`);
    shallow.askedBeforeTheCut = 1;
    between.run = move;
    expect((await r.ask(targets)).health).toMatchObject({ status: "shallow" });
  });

  it("goes on in the next observation when another process added a step first", async () => {
    const r = await repository(2);
    failing.during = () => {
      const other = openPathHistoryStore(r.root);
      other.add(null, r.git(["rev-parse", "HEAD~1"]), ["0/file.ts"]);
      other.close();
    };
    expect(await r.ask(["0/file.ts", NEVER])).toMatchObject({
      ...{ never: [], undecided: ["0/file.ts", NEVER], health: { status: "reading" } },
    });
    expect((await r.ask(["0/file.ts", "1/file.ts", NEVER])).never).toEqual([NEVER]);
  });

  it.each([
    [{ killed: true, code: null, signal: "SIGTERM" }, "git_timed_out"],
    [
      { killed: true, code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" },
      "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    ],
    [{ killed: false, code: 128 }, "128"],
    [{ name: "TypeError" }, "TypeError"],
  ])("keeps what it knows and names the failure (%o)", async (failure, detail) => {
    const r = await repository(2);
    await r.ask([NEVER]);
    await r.commit("new.ts");
    failing.with = Object.assign(new Error("git failed"), failure);
    expect(await r.ask(["0/file.ts", "new.ts", NEVER])).toEqual({
      never: [],
      undecided: [NEVER, "new.ts"],
      health: {
        status: "unavailable",
        reasonCode: "freshness_path_history_unreadable",
        detail,
        waitingDocuments: 0,
      },
    });
  });

  it("tells a folder from a name that only begins like it", async () => {
    const r = await repository(1);
    await r.commit("docs/a-b/file.md");
    expect((await r.ask(["docs/a-b", "docs/a", "docs", "doc"])).never).toEqual(["doc", "docs/a"]);
  });
});

describe("a document that names an absent path while history is unread", () => {
  const MISSING = "docs/missing.md";
  const PLAIN = "docs/plain.md";
  const BROKEN = "[gone](gone.md)";

  async function observed() {
    const r = await repository(2);
    await applyInitPlan(await createInitPlan({ root: r.root, projectId: "prj_pathhistory" }));
    await r.commit(MISSING, `# Missing\n\n${BROKEN} beside \`docs/never.json\`.\n`);
    await r.commit(PLAIN, `# Plain\n\n${BROKEN} alone.\n`);
    const observe = async () => {
      const seen = await observeDocumentFreshnessFindings({
        repositoryRoot: r.root,
        now: new Date("2026-12-31T00:00:00.000Z"),
      });
      const paths = seen.findings.map((finding) => finding.documentPath);
      return { ...seen, asked: paths.filter((path) => [MISSING, PLAIN].includes(path)) };
    };
    return { ...r, observe };
  }

  it("is not asked, is counted, and leaves the observation incomplete", async () => {
    const r = await observed();
    // Without the first commit's tree Git cannot say what that commit added.
    const tree = r.git(["rev-parse", "HEAD~3^{tree}"]);
    await rm(resolve(r.root, ".git/objects", tree.slice(0, 2), tree.slice(2)), { force: true });
    const seen = await r.observe();
    expect(seen.asked).toEqual([PLAIN]);
    expect(seen.complete).toBe(false);
    expect(seen.pathHistory).toMatchObject({
      ...{ status: "unavailable", reasonCode: "freshness_path_history_unreadable" },
      ...{ waitingDocuments: 1 },
    });
  });

  it("is asked about what is gone, and not about what never was, once history is read", async () => {
    const r = await observed();
    const seen = await r.observe();
    expect(seen.asked).toEqual([MISSING, PLAIN]);
    expect(seen.pathHistory).toEqual({ status: "read", waitingDocuments: 0 });
    const finding = seen.findings.find(({ documentPath }) => documentPath === MISSING)!;
    expect(finding.connectedPathChanges.map(({ path }) => path)).toEqual(["docs/gone.md"]);
  });
});
