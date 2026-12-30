import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import {
  documentUnlinkedBacklogNotice,
  documentUnlinkedNotice,
} from "../src/document-freshness-notice.js";
import { DOCUMENT_FRESHNESS_SUSPICION_ROOT } from "../src/document-freshness-suspicion-files.js";
import { checkDocumentFreshnessAtTurnEnd } from "../src/document-freshness-turn-end.js";
import {
  everyUnlinkedDocument,
  keepDocumentAlone,
  nextUnlinked,
  takeUnlinkedForTurnEnd,
  UNLINKED_ASK_INTERVAL_MILLISECONDS,
  UNLINKED_TURN_END_BATCH,
  unlinkedAskDue,
  unlinkedStanding,
  withAsked,
  withoutSettled,
} from "../src/document-unlinked-backlog.js";
import {
  readUnlinkedBacklog,
  UNLINKED_BACKLOG_PATH,
  updateUnlinkedBacklog,
  type UnlinkedRoute,
} from "../src/document-unlinked-backlog-store.js";
import { refreshRelationWeb } from "../src/relation-web-refresh.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const START = new Date("2026-12-29T00:00:00.000Z");
const after = (milliseconds: number) => new Date(START.getTime() + milliseconds);
const GUIDE = "docs/specifications/guide.md";
const README = "docs/specifications/README.md";
const old = (count: number) =>
  Array.from({ length: count }, (_, index) => `docs/specifications/old-${index}.md`);

/** A checkout that holds `alone`, documents nothing links, from before any turn. */
async function repository(alone: readonly string[], route: UnlinkedRoute | null = "turn_end") {
  const root = await mkdtemp(join(tmpdir(), "lervo-unlinked-backlog-"));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_unlinkedbacklog" }));
  const write = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  };
  await write(README, "# Docs\n\n[Guide](guide.md)\n");
  await write(GUIDE, "# Guide\n");
  for (const path of alone) await write(path, "# Old\n");
  git("add", "-A");
  git("commit", "-q", "-m", "change");
  const look = (now: Date) => refreshRelationWeb(root, { commands: [], now });
  await look(START);
  if (route !== null) await updateUnlinkedBacklog(root, (backlog) => ({ ...backlog, route }));
  /** The first `Stop` of a turn that wrote `authoredPaths`. */
  const end = async (authoredPaths: string[], now: Date) => {
    const head = git("rev-parse", "HEAD");
    const ended = await checkDocumentFreshnessAtTurnEnd({
      root,
      stateRoot: root,
      change: {
        baseRevision: head,
        headRevision: head,
        authoredPaths,
        createdCommits: [],
        commitStarts: [],
      },
      turnStartedAt: now,
      sessionDigest: "sha256:session",
      checkoutDigest: "sha256:checkout",
      workId: null,
      now,
      record: true,
    });
    if (ended.status !== "checked") throw new Error(ended.notice);
    return ended;
  };
  const stop = async (authoredPaths: string[], now: Date) => {
    const { blockReason, backlogFailure } = await end(authoredPaths, now);
    expect(backlogFailure).toBeNull();
    return blockReason;
  };
  return { root, write, look, end, stop };
}

const backlogOf = async (root: string) => (await readUnlinkedBacklog(root)).backlog;

describe("ADR-1108 documents unlinked before anybody was asked", () => {
  it("asks a turn about a few of them, once a day, and about others the next time", async () => {
    const paths = old(UNLINKED_TURN_END_BATCH + 2);
    const { stop } = await repository(paths);
    expect(await stop([GUIDE], START)).toBe(
      documentUnlinkedBacklogNotice(paths.slice(0, UNLINKED_TURN_END_BATCH)),
    );
    expect(await stop([GUIDE], after(UNLINKED_ASK_INTERVAL_MILLISECONDS - 1))).toBeNull();
    // Those never asked about come first, then the ones asked about the longest ago.
    expect(await stop([GUIDE], after(UNLINKED_ASK_INTERVAL_MILLISECONDS))).toBe(
      documentUnlinkedBacklogNotice([
        ...paths.slice(UNLINKED_TURN_END_BATCH),
        ...paths.slice(0, UNLINKED_TURN_END_BATCH - 2),
      ]),
    );
  });

  it("asks about none that the main checkout links, though the turn's own checkout does not yet", async () => {
    const [first, second] = old(2) as [string, string];
    const main = await repository([first, second]);
    const branch = await repository([first, second]);
    await main.write(README, "# Docs\n\n[Guide](guide.md) [First](old-0.md)\n");
    await main.look(after(1));
    const input = { root: branch.root, stateRoot: main.root, named: [], now: after(2) };
    expect(await takeUnlinkedForTurnEnd(input)).toEqual([second]);
    // Nor about one that the turn's checkout links and the main one does not yet.
    await updateUnlinkedBacklog(main.root, (backlog) => ({ ...backlog, askedAt: null }));
    await branch.write(README, "# Docs\n\n[Guide](guide.md) [Second](old-1.md)\n");
    await branch.look(after(3));
    expect(await takeUnlinkedForTurnEnd(input)).toEqual([]);
  });

  it.each([["record" as const], [null]])("asks no turn while the route is %s", async (route) => {
    const { root, stop } = await repository(old(1), route);
    expect(await stop([GUIDE], START)).toBeNull();
    expect((await backlogOf(root)).askedAt).toBeNull();
  });

  it("names a document of the turn once, and the older ones after it", async () => {
    const [first, second] = old(2) as [string, string];
    const { stop, write } = await repository([first, second]);
    await write(first, "# Old\n\nMore.\n");
    expect(await stop([first], START)).toBe(
      [documentUnlinkedNotice([first]), documentUnlinkedBacklogNotice([second])].join("\n"),
    );
  });

  it("asks neither the turn that writes it nor a later one about a document with a reason", async () => {
    const [first, second] = old(2) as [string, string];
    const { root, stop, write } = await repository([first, second]);
    await keepDocumentAlone(root, first, "Opened by its address", START);
    await write(first, "# Old\n\nMore.\n");
    expect(await stop([first], START)).toBe(documentUnlinkedBacklogNotice([second]));
    expect(await unlinkedStanding(root)).toEqual({
      aloneCount: 1,
      route: "turn_end",
      batch: null,
      failure: null,
    });
  });

  it("drops a reason once a document links it, and keeps one for a document only a branch holds", async () => {
    const [first, second] = old(2) as [string, string];
    const branch = "docs/specifications/branch.md";
    const { root, write, look } = await repository([first, second]);
    for (const path of [first, second, branch]) await keepDocumentAlone(root, path, "Why", START);
    await updateUnlinkedBacklog(root, (backlog) => withAsked(backlog, [first, second], START));
    await write(README, "# Docs\n\n[Guide](guide.md) [First](old-0.md)\n");
    await look(after(1));
    const settledAt = async (now: Date) =>
      withoutSettled(root, await backlogOf(root), everyUnlinkedDocument(root), now);
    const soon = await settledAt(after(1));
    expect(Object.keys(soon.alone).sort()).toEqual([branch, second]);
    expect(Object.keys(soon.asked)).toEqual([second]);
    expect(Object.keys((await settledAt(after(31 * 24 * 60 * 60_000))).alone)).toEqual([second]);
  });

  it("keeps a reason that a branch gave while the main checkout still has the link it took", async () => {
    const [document] = old(1) as [string];
    const { root, write, look } = await repository([document]);
    const link = (...names: string[]) =>
      write(README, `# Docs\n\n${names.map((name) => `[Doc](${name})`).join(" ")}\n`);
    const settle = async (now: Date) => {
      await look(now);
      return updateUnlinkedBacklog(root, (backlog) =>
        withoutSettled(root, backlog, everyUnlinkedDocument(root), now),
      );
    };
    await link("guide.md", "old-0.md");
    await look(after(1));
    await keepDocumentAlone(root, document, "Why", after(1));
    expect((await settle(after(2))).alone[document]?.linkedBy).toEqual([README]);
    // The branch landed. From now on the same document's link is a new one.
    await link("guide.md");
    const landed = await settle(after(3));
    expect(landed.alone[document]).toMatchObject({ linkedBy: null });
    // Nothing changed since, so the same state comes back and none is written.
    expect(withoutSettled(root, landed, everyUnlinkedDocument(root), after(3))).toBe(landed);
    await link("guide.md", "old-0.md");
    expect((await settle(after(4))).alone).toEqual({});
  });

  it("ends a reason that a branch gave when another document links it, or after 30 days", async () => {
    const [document] = old(1) as [string];
    const { root, write, look } = await repository([document]);
    await write(README, "# Docs\n\n[Guide](guide.md) [Doc](old-0.md)\n");
    await look(after(1));
    await keepDocumentAlone(root, document, "Why", START);
    const settledAt = async (now: Date) =>
      Object.keys(
        withoutSettled(root, await backlogOf(root), everyUnlinkedDocument(root), now).alone,
      );
    const days = (count: number) => after(count * 24 * 60 * 60_000);
    expect(await settledAt(days(29))).toEqual([document]);
    expect(await settledAt(days(30))).toEqual([]);
    // Its own link to itself is no other document's.
    await write(document, "# Old\n\n[Here](old-0.md)\n");
    await look(after(2));
    expect(await settledAt(after(2))).toEqual([document]);
    await write(GUIDE, "# Guide\n\n[Doc](old-0.md)\n");
    await look(after(3));
    expect(await settledAt(after(3))).toEqual([]);
  });

  it("chooses by the oldest question and says when one is due", () => {
    const empty = {
      schemaVersion: 1 as const,
      alone: { c: { reason: "Why", at: START.toISOString(), linkedBy: null } },
      asked: { a: after(5).toISOString(), b: START.toISOString() },
      route: null,
      batch: null,
      askedAt: null,
      failure: null,
    };
    expect(nextUnlinked(empty, ["a", "b", "c", "d"], 9)).toEqual(["d", "b", "a"]);
    expect(unlinkedAskDue(empty, START)).toBe(true);
    // A time in the future tells no age, so it holds no question back.
    const ahead = { ...empty, askedAt: after(1).toISOString() };
    expect(unlinkedAskDue(ahead, START)).toBe(true);
    expect(unlinkedAskDue(ahead, after(2))).toBe(false);
  });

  it("says that a damaged state asked nobody, holds no turn for it, and keeps the file at the next write", async () => {
    const { root, end, write } = await repository(old(1));
    await write(UNLINKED_BACKLOG_PATH, '{"schemaVersion":1,"alone":[]}');
    expect(await unlinkedStanding(root)).toEqual({ unknown: "unlinked_backlog_content_invalid" });
    expect(await end([GUIDE], START)).toMatchObject({
      status: "checked",
      blockReason: null,
      backlogFailure: expect.stringContaining("content_invalid") as string,
    });
    await keepDocumentAlone(root, "docs/specifications/old-0.md", "Why", START);
    expect(Object.keys((await backlogOf(root)).alone)).toHaveLength(1);
    expect(await readdir(resolve(root, DOCUMENT_FRESHNESS_SUSPICION_ROOT))).toContainEqual(
      expect.stringMatching(/^unlinked\.damaged-\d+\.json$/u),
    );
  });
});
