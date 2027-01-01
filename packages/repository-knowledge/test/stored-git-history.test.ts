import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { authorHistory, withAuthorHistoryReuse } from "../src/document-author-history.js";
import { gitDocumentStalenessPort } from "../src/document-staleness-git.js";
import {
  firstParent,
  firstParentChanges,
  rememberedFirstParentChanges,
} from "../src/first-parent-changes.js";
import { observeProcessCost } from "../src/index.js";
import { withKeptGitHistory } from "../src/lint-git-history.js";
import { StoredAuthorHistory } from "../src/stored-author-history.js";
import { storedDocumentRevisions } from "../src/stored-document-revisions.js";
import type { KeyedPreparationProjection } from "../src/types.js";
import { wholeHistoryStamp } from "../src/whole-history-stamp.js";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function git(root: string, ...args: string[]): string {
  const identity = ["-c", "user.name=Developer", "-c", "user.email=author@example.com"];
  return execFileSync("git", [...identity, ...args], { cwd: root, encoding: "utf8" }).trim();
}

async function commit(root: string, path: string, content: string, author = "Developer") {
  await writeFile(resolve(root, path), content);
  git(root, "add", "--", path);
  git(root, "commit", "-qm", `docs: ${path}`, `--author=${author} <author@example.com>`);
  return git(root, "rev-parse", "HEAD");
}

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-stored-history-"));
  roots.push(root);
  git(root, "init", "-q", "-b", "main");
  await commit(root, "a.md", "# A\n");
  await commit(root, "b.md", "# B\n");
  await commit(root, "c.md", "# C\n");
  return root;
}

/** `git log` processes over documents that `run` started; the check of new commits is not one. */
async function documentLogs(run: () => Promise<unknown>): Promise<number> {
  const observer = observeProcessCost();
  try {
    await run();
    return Object.values(observer.snapshot().scopes).reduce(
      (total, scope) => total + (scope.gitProcesses.log ?? 0),
      0,
    );
  } finally {
    observer.close();
  }
}

async function authorsOf(
  root: string,
  chunks: string[][],
  stored: KeyedPreparationProjection | null,
) {
  const kept = new StoredAuthorHistory(root, stored, rememberedFirstParentChanges(root));
  const read = () => Promise.all(chunks.map((chunk) => authorHistory(root, chunk)));
  const histories = await withAuthorHistoryReuse(read, kept);
  return { histories, fresh: await read(), snapshot: kept.snapshot() };
}

const markdown = ["*.md"];

async function revisionsOf(root: string, stored: KeyedPreparationProjection | null) {
  const port = storedDocumentRevisions({
    changesSince: rememberedFirstParentChanges(root),
    git: gitDocumentStalenessPort(root),
    parentOf: (commit) => firstParent(root, commit),
    stored,
  });
  const latest = await port.git.latestPathRevisions(markdown);
  const fresh = await gitDocumentStalenessPort(root).latestPathRevisions(markdown);
  return { latest, fresh, snapshot: port.snapshot() };
}

/** Orders only rank changes, so two answers agree when they rank the same changes the same way. */
const ranked = (revisions: Awaited<ReturnType<typeof revisionsOf>>["latest"]) => {
  const orders = [...new Set([...revisions.values()].map(({ order }) => order))].sort(
    (left, right) => left - right,
  );
  return [...revisions]
    .map(([path, revision]) => ({ path, ...revision, order: orders.indexOf(revision.order) }))
    .sort((left, right) => left.path.localeCompare(right.path));
};

describe("kept Git histories", () => {
  it("read nothing at the same commit and store nothing again", async () => {
    const root = await repository();
    const authors = await authorsOf(root, [["a.md", "b.md"]], null);
    const revisions = await revisionsOf(root, null);
    expect(authors.snapshot).not.toBeNull();
    expect(revisions.snapshot).not.toBeNull();
    const kept = new StoredAuthorHistory(
      root,
      authors.snapshot,
      rememberedFirstParentChanges(root),
    );
    const port = storedDocumentRevisions({
      changesSince: rememberedFirstParentChanges(root),
      git: gitDocumentStalenessPort(root),
      parentOf: (commit) => firstParent(root, commit),
      stored: revisions.snapshot,
    });
    const logs = await documentLogs(async () => {
      expect(
        await withAuthorHistoryReuse(() => authorHistory(root, ["a.md", "b.md"]), kept),
      ).toEqual(authors.fresh[0]);
      expect(await port.git.latestPathRevisions(markdown)).toEqual(revisions.fresh);
    });
    expect(logs).toBe(0);
    expect(kept.snapshot()).toBeNull();
    expect(port.snapshot()).toBeNull();
  });

  it("read again only the documents a later commit changed", async () => {
    const root = await repository();
    const chunks = [["a.md"], ["b.md", "c.md"]];
    const earlier = await authorsOf(root, chunks, null);
    const revisions = await revisionsOf(root, null);
    const head = await commit(root, "a.md", "# A\n\nAgain.\n", "Another");
    const kept = new StoredAuthorHistory(
      root,
      earlier.snapshot,
      rememberedFirstParentChanges(root),
    );
    expect(await kept.find(head, ["a.md"])).toBeNull();
    expect(await kept.find(head, ["b.md", "c.md"])).toEqual(earlier.fresh[1]);
    const later = await authorsOf(root, chunks, earlier.snapshot);
    expect(later.histories).toEqual(later.fresh);
    expect(later.histories[0]).not.toEqual(earlier.histories[0]);
    const after = await revisionsOf(root, revisions.snapshot);
    expect(ranked(after.latest)).toEqual(ranked(after.fresh));
    expect(after.latest.get("a.md")!.order).toBeLessThan(after.latest.get("c.md")!.order);
  });

  it("answer as a fresh read after a side branch is merged", async () => {
    const root = await repository();
    const chunks = [["a.md"], ["b.md"], ["c.md"]];
    const earlier = await authorsOf(root, chunks, null);
    const revisions = await revisionsOf(root, null);
    git(root, "checkout", "-qb", "side", "HEAD~1");
    await commit(root, "a.md", "# A\n\nFrom the side.\n", "Side");
    git(root, "checkout", "-q", "main");
    await commit(root, "b.md", "# B\n\nOn main.\n", "Main");
    git(root, "merge", "-q", "--no-ff", "-m", "merge side", "side");
    const later = await authorsOf(root, chunks, earlier.snapshot);
    expect(later.histories).toEqual(later.fresh);
    expect(later.histories[0]).not.toEqual(earlier.histories[0]);
    const after = await revisionsOf(root, revisions.snapshot);
    expect(ranked(after.latest)).toEqual(ranked(after.fresh));
  });

  it("read only the new commits when the tip commit is replaced on a later base", async () => {
    const root = await repository();
    await commit(root, "a.md", "# A\n\nAgain.\n");
    const base = git(root, "rev-parse", "HEAD");
    await writeFile(resolve(root, "a.md"), "# A\n\nAssembled.\n");
    const kept = await commit(root, "d.md", "# D\n");
    git(root, "commit", "-q", "--amend", "-am", "docs: assembled");
    const stored = git(root, "rev-parse", "HEAD");
    expect(stored).not.toBe(kept);
    const chunks = [["a.md"], ["b.md"], ["c.md"], ["d.md"]];
    const authors = await authorsOf(root, chunks, null);
    const revisions = await revisionsOf(root, null);

    git(root, "reset", "-q", "--hard", base);
    await commit(root, "b.md", "# B\n\nOn the base.\n", "Another");
    const head = await commit(root, "e.md", "# E\n");

    expect(await firstParentChanges(root, stored, head)).toEqual({
      paths: new Set(["a.md", "b.md", "d.md", "e.md"]),
      shared: base,
    });
    const keptAuthors = new StoredAuthorHistory(
      root,
      authors.snapshot,
      rememberedFirstParentChanges(root),
    );
    expect(await keptAuthors.find(head, ["a.md"])).toBeNull();
    expect(await keptAuthors.find(head, ["b.md"])).toBeNull();
    expect(await keptAuthors.find(head, ["c.md"])).toEqual(authors.fresh[2]);

    const asked: unknown[] = [];
    const plain = gitDocumentStalenessPort(root);
    const port = storedDocumentRevisions({
      changesSince: rememberedFirstParentChanges(root),
      git: {
        ...plain,
        latestPathRevisions: (pathspecs, range) => {
          asked.push(range);
          return plain.latestPathRevisions(pathspecs, range);
        },
      },
      parentOf: (commit) => firstParent(root, commit),
      stored: revisions.snapshot,
    });
    const latest = await port.git.latestPathRevisions(markdown);
    expect(ranked(latest)).toEqual(ranked(await plain.latestPathRevisions(markdown)));
    expect(latest.has("d.md")).toBe(false);
    const parent = git(root, "rev-parse", "HEAD~1");
    expect(asked).toEqual([
      { tip: parent, since: base },
      { tip: head, since: parent },
    ]);
  });

  it("are read whole when the kept commit is further from what both lines share", async () => {
    const root = await repository();
    const earlier = await authorsOf(root, [["a.md"], ["c.md"]], null);
    const revisions = await revisionsOf(root, null);
    git(root, "reset", "-q", "--hard", "HEAD~2");
    await commit(root, "a.md", "# A\n\nInstead of B and C.\n");
    const later = await authorsOf(root, [["a.md"], ["c.md"]], earlier.snapshot);
    expect(later.histories).toEqual(later.fresh);
    const after = await revisionsOf(root, revisions.snapshot);
    expect(ranked(after.latest)).toEqual(ranked(after.fresh));
    expect(after.latest.has("c.md")).toBe(false);
  });

  it("are read whole on a line that shares no commit", async () => {
    const root = await repository();
    const stored = git(root, "rev-parse", "HEAD");
    const revisions = await revisionsOf(root, null);
    git(root, "checkout", "-q", "--orphan", "other");
    git(root, "commit", "-qm", "docs: start over");
    expect(await firstParentChanges(root, stored, git(root, "rev-parse", "HEAD"))).toBeNull();
    const after = await revisionsOf(root, revisions.snapshot);
    expect(ranked(after.latest)).toEqual(ranked(after.fresh));
  });

  it("ignore stored values of another version", async () => {
    const root = await repository();
    const authors = await authorsOf(root, [["a.md"]], null);
    const wrong: KeyedPreparationProjection = {
      header: { ...(authors.snapshot!.header as object), schemaVersion: 0 },
      entries: [...authors.snapshot!.entries],
    };
    const kept = new StoredAuthorHistory(root, wrong, rememberedFirstParentChanges(root));
    expect(await kept.find(git(root, "rev-parse", "HEAD"), ["a.md"])).toBeNull();
  });
});

const paths = ["a.md", "b.md", "c.md"];

/** One lint's reads of both histories, with `during` happening right before them. */
async function lintReads(root: string, during: () => void | Promise<void> = () => undefined) {
  const { value, unstoredHistories } = await withKeptGitHistory(root, async (port) => {
    await during();
    return {
      authors: await authorHistory(root, paths),
      latest: ranked(await port.latestPathRevisions(markdown)),
    };
  });
  return { ...value, unstoredHistories };
}

async function freshReads(root: string) {
  return {
    authors: await authorHistory(root, paths),
    latest: ranked(await gitDocumentStalenessPort(root).latestPathRevisions(markdown)),
  };
}

/** A clone with whole history, and its ways to lose a part of it and to get it back. */
async function clone(): Promise<string> {
  const origin = await repository();
  await commit(origin, "a.md", "# A\n\nAgain.\n", "Another");
  const root = await mkdtemp(resolve(tmpdir(), "lervo-stored-clone-"));
  roots.push(root);
  git(root, "clone", "-q", `file://${origin}`, ".");
  return root;
}

const cuts = {
  "a shallow fetch": {
    cut: (root: string) => void git(root, "fetch", "-q", "--depth", "1", "origin", "main"),
    mend: (root: string) => void git(root, "fetch", "-q", "--unshallow", "origin"),
  },
  "a replacement ref": {
    cut: (root: string) => void git(root, "replace", "--graft", "HEAD"),
    mend: (root: string) => void git(root, "replace", "-d", "HEAD"),
  },
  "a grafts file": {
    cut: async (root: string) => {
      await mkdir(resolve(root, ".git/info"), { recursive: true });
      await writeFile(resolve(root, ".git/info/grafts"), `${git(root, "rev-parse", "HEAD")}\n`);
    },
    mend: (root: string) => rm(resolve(root, ".git/info/grafts")),
  },
};

const moved = ["author-histories", "document-revisions"].map((cache) => ({
  cache,
  code: "preparation_cache_history_moved",
}));

describe("the histories one lint keeps", () => {
  it("answer the next lint without a read of any document's history", async () => {
    const root = await clone();
    expect((await lintReads(root)).unstoredHistories).toEqual([]);
    let again: Awaited<ReturnType<typeof lintReads>>;
    expect(await documentLogs(async () => void (again = await lintReads(root)))).toBe(0);
    expect(again!).toEqual({ ...(await freshReads(root)), unstoredHistories: [] });
  });

  for (const [name, { cut, mend }] of Object.entries(cuts)) {
    it(`are not written when ${name} cuts them while they are read`, async () => {
      const root = await clone();
      const whole = await freshReads(root);
      const during = await lintReads(root, () => cut(root));
      expect(during.authors).not.toEqual(whole.authors);
      expect(during.unstoredHistories).toEqual(moved);
      await mend(root);
      await commit(root, "code.ts", "export {};\n");
      expect(await lintReads(root)).toEqual({
        ...(await freshReads(root)),
        unstoredHistories: [],
      });
    });

    it(`are not written when ${name} is taken back before the lint ends`, async () => {
      const root = await clone();
      // Git leaves the directories it made, so the second time only what is inside them changes.
      await cut(root);
      await mend(root);
      const { value, unstoredHistories } = await withKeptGitHistory(root, async (port) => {
        await cut(root);
        const authors = await authorHistory(root, paths);
        await port.latestPathRevisions(markdown);
        await mend(root);
        return authors;
      });
      const fresh = await freshReads(root);
      expect(value).not.toEqual(fresh.authors);
      expect(unstoredHistories).toEqual(moved);
      expect(await lintReads(root)).toEqual({ ...fresh, unstoredHistories: [] });
    });

    it(`are neither used nor written under ${name}, and hold again after it`, async () => {
      const root = await clone();
      const whole = await lintReads(root);
      await cut(root);
      const under = await lintReads(root);
      expect(under).toEqual({ ...(await freshReads(root)), unstoredHistories: [] });
      expect(under.authors).not.toEqual(whole.authors);
      await mend(root);
      let after: Awaited<ReturnType<typeof lintReads>>;
      expect(await documentLogs(async () => void (after = await lintReads(root)))).toBe(0);
      expect(after!).toEqual(whole);
    });
  }

  it("are not vouched for across a replacement taken back in a ref table", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-stored-reftable-"));
    roots.push(root);
    git(root, "init", "-q", "-b", "main", "--ref-format=reftable");
    await commit(root, "a.md", "# A\n");
    await commit(root, "a.md", "# A\n\nAgain.\n");
    const before = await wholeHistoryStamp(root);
    expect(before).not.toBeNull();
    expect(await wholeHistoryStamp(root)).toBe(before);
    const { cut, mend } = cuts["a replacement ref"];
    cut(root);
    expect(await wholeHistoryStamp(root)).toBeNull();
    mend(root);
    const after = await wholeHistoryStamp(root);
    expect(after).not.toBeNull();
    expect(after).not.toBe(before);
  });

  it("are not vouched for across a replacement whose file alone came and went", async () => {
    const root = await clone();
    const { cut, mend } = cuts["a replacement ref"];
    cut(root);
    mend(root);
    const before = await wholeHistoryStamp(root);
    const head = git(root, "rev-parse", "HEAD");
    await writeFile(resolve(root, ".git/refs/replace", head), `${head}\n`);
    await rm(resolve(root, ".git/refs/replace", head));
    const after = await wholeHistoryStamp(root);
    expect(after).not.toBeNull();
    expect(after).not.toBe(before);
  });

  it("are neither used nor written under replacement refs the environment names", async () => {
    const root = await clone();
    const whole = await lintReads(root);
    cuts["a replacement ref"].cut(root);
    const head = git(root, "rev-parse", "HEAD");
    git(root, "update-ref", `refs/elsewhere/${head}`, `refs/replace/${head}`);
    cuts["a replacement ref"].mend(root);
    vi.stubEnv("GIT_REPLACE_REF_BASE", "refs/elsewhere/");
    const under = await lintReads(root);
    expect(under).toEqual({ ...(await freshReads(root)), unstoredHistories: [] });
    expect(under.authors).not.toEqual(whole.authors);
    vi.unstubAllEnvs();
    expect(await lintReads(root)).toEqual(whole);
  });

  it("stay as an earlier lint wrote them when a later one cannot write", async () => {
    const root = await clone();
    await lintReads(root);
    await commit(root, "b.md", "# B\n\nAgain.\n", "Another");
    const { cut, mend } = cuts["a replacement ref"];
    expect((await lintReads(root, () => cut(root))).unstoredHistories).toEqual(moved);
    mend(root);
    const logs = await documentLogs(async () => {
      expect(await lintReads(root)).toEqual({ ...(await freshReads(root)), unstoredHistories: [] });
    });
    expect(logs).toBeGreaterThan(0);
  });
});
