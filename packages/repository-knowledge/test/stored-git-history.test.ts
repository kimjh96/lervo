import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { authorHistory, withAuthorHistoryReuse } from "../src/document-author-history.js";
import { gitDocumentStalenessPort } from "../src/document-staleness-git.js";
import { firstParentChanges } from "../src/first-parent-changes.js";
import { observeProcessCost } from "../src/index.js";
import { StoredAuthorHistory } from "../src/stored-author-history.js";
import { storedDocumentRevisions } from "../src/stored-document-revisions.js";
import type { KeyedPreparationProjection } from "../src/types.js";

const roots: string[] = [];
afterEach(async () => {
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
  const kept = await StoredAuthorHistory.open(root, async () => stored);
  const read = () => Promise.all(chunks.map((chunk) => authorHistory(root, chunk)));
  const histories = await withAuthorHistoryReuse(read, kept);
  return { histories, fresh: await read(), snapshot: kept?.snapshot() ?? null };
}

const markdown = ["*.md"];

async function revisionsOf(root: string, stored: KeyedPreparationProjection | null) {
  const port = storedDocumentRevisions({ root, git: gitDocumentStalenessPort(root), stored });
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
    const kept = await StoredAuthorHistory.open(root, async () => authors.snapshot);
    const port = storedDocumentRevisions({
      root,
      git: gitDocumentStalenessPort(root),
      stored: revisions.snapshot,
    });
    const logs = await documentLogs(async () => {
      expect(
        await withAuthorHistoryReuse(() => authorHistory(root, ["a.md", "b.md"]), kept),
      ).toEqual(authors.fresh[0]);
      expect(await port.git.latestPathRevisions(markdown)).toEqual(revisions.fresh);
    });
    expect(logs).toBe(0);
    expect(kept!.snapshot()).toBeNull();
    expect(port.snapshot()).toBeNull();
  });

  it("read again only the documents a later commit changed", async () => {
    const root = await repository();
    const chunks = [["a.md"], ["b.md", "c.md"]];
    const earlier = await authorsOf(root, chunks, null);
    const revisions = await revisionsOf(root, null);
    const head = await commit(root, "a.md", "# A\n\nAgain.\n", "Another");
    const kept = await StoredAuthorHistory.open(root, async () => earlier.snapshot);
    expect(await kept!.find(head, ["a.md"])).toBeNull();
    expect(await kept!.find(head, ["b.md", "c.md"])).toEqual(earlier.fresh[1]);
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

  it("are read whole when the commit left the kept one's first-parent line", async () => {
    const root = await repository();
    const earlier = await authorsOf(root, [["a.md"], ["c.md"]], null);
    const revisions = await revisionsOf(root, null);
    const stored = git(root, "rev-parse", "HEAD");
    git(root, "reset", "-q", "--hard", "HEAD~1");
    const head = await commit(root, "a.md", "# A\n\nInstead of C.\n");
    expect(await firstParentChanges(root, stored, head)).toBeNull();
    const later = await authorsOf(root, [["a.md"], ["c.md"]], earlier.snapshot);
    expect(later.histories).toEqual(later.fresh);
    const after = await revisionsOf(root, revisions.snapshot);
    expect(after.latest).toEqual(after.fresh);
    expect(after.latest.has("c.md")).toBe(false);
  });

  it("are neither kept nor used where a commit does not name its history", async () => {
    const root = await repository();
    const authors = await authorsOf(root, [["a.md"]], null);
    const revisions = await revisionsOf(root, null);
    const shallow = await mkdtemp(resolve(tmpdir(), "lervo-stored-shallow-"));
    roots.push(shallow);
    execFileSync("git", ["clone", "-q", "--depth", "1", `file://${root}`, shallow]);
    git(root, "replace", "--graft", "HEAD");
    for (const cut of [shallow, root]) {
      expect(await StoredAuthorHistory.open(cut, async () => authors.snapshot)).toBeNull();
      const answered = await revisionsOf(cut, revisions.snapshot);
      expect(answered.latest).toEqual(answered.fresh);
      expect(answered.latest).not.toEqual(revisions.latest);
      expect(answered.snapshot).toBeNull();
    }
  });

  it("ignore stored values of another version", async () => {
    const root = await repository();
    const authors = await authorsOf(root, [["a.md"]], null);
    const wrong: KeyedPreparationProjection = {
      header: { ...(authors.snapshot!.header as object), schemaVersion: 0 },
      entries: [...authors.snapshot!.entries],
    };
    const kept = await StoredAuthorHistory.open(root, async () => wrong);
    expect(await kept!.find(git(root, "rev-parse", "HEAD"), ["a.md"])).toBeNull();
  });
});
