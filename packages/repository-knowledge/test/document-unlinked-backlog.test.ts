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
  readUnlinkedBacklog,
  UNLINKED_ASK_INTERVAL_MILLISECONDS,
  UNLINKED_BACKLOG_PATH,
  UNLINKED_TURN_END_BATCH,
  unlinkedAskDue,
  unlinkedStanding,
  updateUnlinkedBacklog,
  withAsked,
  withoutSettled,
  type UnlinkedRoute,
} from "../src/document-unlinked-backlog.js";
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
  const stop = async (authoredPaths: string[], now: Date) => {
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
    return ended.blockReason;
  };
  return { root, write, look, stop };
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

  it("chooses by the oldest question and says when one is due", () => {
    const empty = {
      schemaVersion: 1 as const,
      alone: { c: { reason: "Why", at: START.toISOString() } },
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

  it("reads a damaged state as unknown, asks nobody by it, and keeps the file at the next write", async () => {
    const { root, stop, write } = await repository(old(1));
    await write(UNLINKED_BACKLOG_PATH, '{"schemaVersion":1,"alone":[]}');
    expect(await unlinkedStanding(root)).toEqual({ unknown: "unlinked_backlog_content_invalid" });
    expect(await stop([GUIDE], START)).toBeNull();
    await keepDocumentAlone(root, "docs/specifications/old-0.md", "Why", START);
    expect(Object.keys((await backlogOf(root)).alone)).toHaveLength(1);
    expect(await readdir(resolve(root, DOCUMENT_FRESHNESS_SUSPICION_ROOT))).toContainEqual(
      expect.stringMatching(/^unlinked\.damaged-\d+\.json$/u),
    );
  });
});
