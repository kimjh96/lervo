import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";

import { askGitEachTime } from "../src/kept-git-answers.js";
import { gitBlobNames } from "../src/git-blob-name.js";
import {
  joinedSuspicion,
  openSuspicions,
  raisedRevisions,
} from "../src/document-freshness-joined-suspicion.js";
import type { QueuedDocumentFreshnessSuspicion } from "../src/document-freshness-suspicion-queue.js";
import { sha256 } from "../src/integrity.js";

const DOCUMENT = "one.md";
const directories: string[] = [];
afterEach(async () => {
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});

const lines = (count: number, word: string) =>
  Array.from({ length: count }, (_, index) => `${word} ${index}\n`).join("");

/** A repository where each `change` commits one file, and the suspicion that commit raises. */
async function repository() {
  const root = await mkdtemp(join(tmpdir(), "lervo-joined-"));
  directories.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  const commit = async (path: string, content: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
    git("add", "-A");
    git("commit", "-q", "-m", `change ${path}`);
  };
  await commit(DOCUMENT, "# One\n");
  let hour = 0;
  const change = async (
    path: string,
    content = "changed\n",
  ): Promise<QueuedDocumentFreshnessSuspicion> => {
    const baseRevision = git("rev-parse", "HEAD");
    await commit(path, content);
    const occurredAt = new Date(Date.UTC(2026, 11, 29, (hour += 1))).toISOString();
    return {
      suspicionSetId: `kfsus_${String(hour).padStart(24, "0")}`,
      ...{ occurredAt, baseRevision, headRevision: git("rev-parse", "HEAD") },
      document: {
        ...{ documentPath: DOCUMENT, summary: false },
        reasons: [{ reason: "path_changed", target: `path:${path}`, line: 1, via: null }],
        settlement: { settlement: "queued", documentHash: null, occurredAt },
      },
    };
  };
  const joinOpen = (...open: QueuedDocumentFreshnessSuspicion[]) =>
    raisedRevisions(root, open).then((revisions) =>
      joinedSuspicion({
        root,
        head: git("rev-parse", "HEAD"),
        open,
        revisions,
        ask: askGitEachTime,
      }),
    );
  const open = async (
    suspicions: QueuedDocumentFreshnessSuspicion[],
    answered: Parameters<typeof openSuspicions>[0]["answered"] = [],
  ) => {
    const bytes = await readFile(join(root, DOCUMENT));
    return openSuspicions({
      ...{ suspicions, answered },
      revisions: await raisedRevisions(root, suspicions),
      document: { documentHash: sha256(bytes), blobNames: gitBlobNames(bytes) },
    });
  };
  return { commit, change, join: joinOpen, open };
}

const targets = (suspicion: QueuedDocumentFreshnessSuspicion | undefined) =>
  suspicion?.document.reasons.map(({ target }) => target.slice("path:".length));

it("leaves one open suspicion as it is, so its finding keeps its digest", async () => {
  const repo = await repository();
  const a = await repo.change("a.ts");
  expect(await repo.join(a)).toBe(a);
  expect(await repo.join()).toBeUndefined();
});

it("asks every reason once, from before the oldest change to after the newest", async () => {
  const repo = await repository();
  const a = await repo.change("a.ts");
  const b = await repo.change("b.ts");
  const again = await repo.change("a.ts", "changed again\n");
  const joined = await repo.join(again, b, a);
  expect(targets(joined)).toEqual(["a.ts", "b.ts"]);
  expect(joined).toMatchObject({
    suspicionSetId: again.suspicionSetId,
    occurredAt: again.occurredAt,
    baseRevision: a.baseRevision,
    headRevision: again.headRevision,
  });
  expect(await repo.join(b, { ...a, baseRevision: null })).toMatchObject({
    baseRevision: b.baseRevision,
  });
});

it("lets a change too large to join wait, wherever it stands, and joins the others", async () => {
  const repo = await repository();
  const a = await repo.change("a.ts");
  const large = await repo.change("large.ts", lines(9_000, "a long enough line"));
  const b = await repo.change("b.ts");
  expect(targets(await repo.join(b, large, a))).toEqual(["b.ts", "a.ts"]);
  const newest = await repo.join(large, b, a);
  expect(targets(newest)).toEqual(["b.ts", "a.ts"]);
  // Its answer is as old as what it asked, so it cannot answer the one left out.
  expect(newest!.occurredAt).toBe(b.occurredAt);
  const other = await repo.change("other.ts", lines(9_000, "another long line"));
  expect(await repo.join(other, large)).toBe(other);
});

it("counts every file under a directory a reason names, and a name with a space or no ASCII", async () => {
  const repo = await repository();
  const a = await repo.change("a.ts");
  const wide = await repo.change("parts/large file.ts", lines(9_000, "a long enough line"));
  const named = await repo.change("문서.ts", lines(9_000, "another long line"));
  const [reason] = wide.document.reasons;
  const directory = {
    ...wide,
    document: { ...wide.document, reasons: [{ ...reason!, target: "path:parts" }] },
  };
  for (const large of [wide, named, directory])
    expect(targets(await repo.join(large, a))).toEqual(["a.ts"]);
});

it("asks the newest alone when a later base makes the joined change too large", async () => {
  const repo = await repository();
  const large = lines(9_000, "a long enough line");
  await repo.commit("back.ts", large);
  const first = await repo.change("back.ts", "short\n");
  await repo.commit("back.ts", large);
  const oldest = await repo.change("other.ts", large);
  const b = await repo.change("b.ts");
  // From the oldest base `back.ts` is unchanged; from the base of its own suspicion it is not.
  const before = { ...oldest, baseRevision: `${first.baseRevision}` };
  expect(
    targets(await repo.join(b, { ...first, baseRevision: first.headRevision }, before)),
  ).toEqual(["b.ts"]);
});

it("joins no more reasons than one suspicion holds", async () => {
  const repo = await repository();
  const a = await repo.change("a.ts");
  const b = await repo.change("b.ts");
  const [reason] = b.document.reasons;
  const reasons = Array.from({ length: 256 }, (_, line) => ({ ...reason!, line }));
  const full = { ...b, document: { ...b.document, reasons } };
  expect(await repo.join(full, a)).toEqual(full);
});

it("starts a question where a base is still there, and fails when Git cannot answer at all", async () => {
  const repo = await repository();
  const a = await repo.change("a.ts");
  const b = await repo.change("b.ts");
  const lost = { ...a, baseRevision: "f".repeat(40) };
  const joined = await repo.join(b, lost);
  expect(targets(joined)).toEqual(["b.ts", "a.ts"]);
  expect(joined!.baseRevision).toBe(b.baseRevision);
  expect(await repo.join(lost)).toBe(lost);
  const nowhere = await mkdtemp(join(tmpdir(), "lervo-no-git-"));
  directories.push(nowhere);
  await expect(raisedRevisions(nowhere, [a])).rejects.toThrow();
  const nothing = { ...a, headRevision: null, baseRevision: null };
  expect(await raisedRevisions(nowhere, [nothing])).toEqual({
    documents: new Map(),
    commits: new Set(),
  });
});

it("closes each suspicion by itself: by an answer, or by a later edit of the document", async () => {
  const repo = await repository();
  const before = await repo.change("a.ts");
  await repo.commit(DOCUMENT, "# One\n\nEdited.\n");
  const b = await repo.change("b.ts");
  const c = await repo.change("c.ts");
  const unread = { ...before, headRevision: "f".repeat(40) };
  expect(await repo.open([c, b, before, unread])).toEqual([c, b, unread]);
  const answer = {
    raisedAt: c.occurredAt,
    reasons: [{ reason: "path_changed", target: "path:b.ts", via: null }],
  };
  expect(await repo.open([c, b, before, unread], [answer])).toEqual([c, unread]);
});
