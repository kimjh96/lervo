import { execFileSync } from "node:child_process";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  LERVO_KNOWLEDGE_COMMIT_EMAIL,
  observeProcessCost,
  observeToolGeneratedDocuments,
  withRepositoryKnowledgeScanReuse,
} from "../src/index.js";
import { authorHistory, withAuthorHistoryReuse } from "../src/document-author-history.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function commit(
  root: string,
  path: string,
  content: string,
  author: string,
  email = "author@example.com",
): Promise<void> {
  await writeFile(resolve(root, path), content);
  execFileSync("git", ["add", "--", path], { cwd: root });
  const identity = ["-c", `user.name=${author}`, "-c", `user.email=${email}`];
  execFileSync("git", [...identity, "commit", "-qm", `docs: ${path}`], { cwd: root });
}

/** Two documents that only a bot has committed. */
async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-author-history-"));
  roots.push(root);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  await commit(root, "a.md", "# A\n", "release[bot]");
  await commit(root, "b.md", "# B\n", "release[bot]");
  return root;
}

const owned = async (root: string, paths = ["a.md", "b.md"]) => [
  ...(await observeToolGeneratedDocuments({ repositoryRoot: root, paths, roles: [] })).keys(),
];

/** `git log` processes `run` started. */
async function historyReads(run: () => Promise<unknown>): Promise<number> {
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

describe("author history inside one run", () => {
  it("reads one commit's history of the same documents once, also for callers at one time", async () => {
    const root = await repository();
    const reads = await historyReads(() =>
      withRepositoryKnowledgeScanReuse(async () => {
        expect(await Promise.all([owned(root), owned(root)])).toEqual([
          ["a.md", "b.md"],
          ["a.md", "b.md"],
        ]);
        expect(await owned(root)).toEqual(["a.md", "b.md"]);
      }),
    );
    expect(reads).toBe(1);
  });

  it("reads again after a commit, so a person's change ends the tool's ownership", async () => {
    const root = await repository();
    await withRepositoryKnowledgeScanReuse(async () => {
      expect(await owned(root)).toEqual(["a.md", "b.md"]);
      await commit(root, "a.md", "# A\n\nBy a person.\n", "Developer");
      expect(await owned(root)).toEqual(["b.md"]);
    });
  });

  it("answers another set of documents and another repository from their own history", async () => {
    const root = await repository();
    const other = await repository();
    await commit(other, "a.md", "# A\n\nBy a person.\n", "Developer");
    await withRepositoryKnowledgeScanReuse(async () => {
      expect(await owned(root, ["a.md"])).toEqual(["a.md"]);
      expect(await owned(root)).toEqual(["a.md", "b.md"]);
      expect(await owned(other)).toEqual(["b.md"]);
    });
  });

  it("answers a shallow clone at the same commit from its own history", async () => {
    const root = await repository();
    await commit(root, "a.md", "# A\n\nBy a person.\n", "Developer");
    await commit(root, "b.md", "# B\n\nAgain.\n", "release[bot]");
    const shallow = await mkdtemp(resolve(tmpdir(), "lervo-author-shallow-"));
    roots.push(shallow);
    execFileSync("git", ["clone", "-q", "--depth", "1", `file://${root}`, shallow]);
    await withRepositoryKnowledgeScanReuse(async () => {
      expect(await owned(root)).toEqual(["b.md"]);
      // Its one commit is the bot's and holds both documents.
      expect(await owned(shallow)).toEqual(["a.md", "b.md"]);
    });
  });

  it("leaves Lervo's own commits out of a document's authors", async () => {
    const root = await repository();
    await commit(root, "a.md", "# A\n\nBy Lervo.\n", "Lervo", LERVO_KNOWLEDGE_COMMIT_EMAIL);
    expect(await owned(root)).toEqual(["a.md", "b.md"]);
  });

  it("keeps the 64 newest path sets, so an older one is read again", async () => {
    const root = await repository();
    const set = (index: number) => authorHistory(root, ["a.md", `missing-${index}.md`]);
    const reads = await historyReads(() =>
      withAuthorHistoryReuse(async () => {
        for (let index = 0; index < 65; index += 1) await set(index);
        await set(64);
        await set(0);
      }),
    );
    expect(reads).toBe(66);
  });

  it("asks again after a history Git could not read", async () => {
    const root = await repository();
    // The commit resolves while its tree is missing, so only the history read fails.
    const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: root }).toString().trim();
    const object = resolve(root, ".git/objects", tree.slice(0, 2), tree.slice(2));
    await rename(object, `${object}.away`);
    await withRepositoryKnowledgeScanReuse(async () => {
      expect(await owned(root)).toEqual([]);
      await rename(`${object}.away`, object);
      expect(await owned(root)).toEqual(["a.md", "b.md"]);
    });
  });

  it("keeps nothing for a caller that outlives the run", async () => {
    const root = await repository();
    let settle = () => {};
    const settled = new Promise<void>((done) => (settle = done));
    let late: Promise<number> | undefined;
    await withRepositoryKnowledgeScanReuse(async () => {
      late = settled.then(() =>
        historyReads(async () => {
          await owned(root);
          await owned(root);
        }),
      );
    });
    settle();
    expect(await late).toBe(2);
  });
});
