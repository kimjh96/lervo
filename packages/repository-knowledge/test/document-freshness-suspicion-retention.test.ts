import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  openDocumentFreshnessSuspicions,
  queuedDocumentFreshnessSuspicions,
  type DocumentFreshnessSettlement,
  type DocumentFreshnessSuspicionSetV1,
} from "../src/document-freshness-suspicion-queue.js";
import { retainDocumentFreshnessSuspicionSets } from "../src/document-freshness-suspicion-retention.js";
import {
  readDocumentFreshnessSuspicionStore,
  updateDocumentFreshnessSuspicionSets,
} from "../src/document-freshness-suspicion-store.js";

const now = new Date("2026-12-04T12:00:00.000Z");
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const BOUND = 512;
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true })));
});

type Entry = [
  path: string,
  settlement: DocumentFreshnessSettlement | null,
  reason?: string,
  target?: string,
];
let next = 0;

/** A set recorded `age` milliseconds before `now`. */
function set(
  age: number,
  entries: Entry[],
  enforcementPoint: DocumentFreshnessSuspicionSetV1["enforcementPoint"] = "turn_end",
): DocumentFreshnessSuspicionSetV1 {
  const occurredAt = new Date(now.getTime() - age).toISOString();
  return {
    schemaVersion: 1,
    suspicionSetId: `kfsus_${String((next += 1)).padStart(24, "0")}`,
    enforcementPoint,
    changeDigest: `sha256:${"a".repeat(64)}`,
    baseRevision: null,
    headRevision: null,
    workId: null,
    occurredAt,
    documents: entries.map(([documentPath, settlement, reason = "path_changed", target = "a"]) => ({
      documentPath,
      summary: false,
      reasons: [
        { reason: reason as "path_changed", target: `path:src/${target}.ts`, line: 3, via: null },
      ],
      settlement: settlement === null ? null : { settlement, documentHash: null, occurredAt },
    })),
    truncatedCount: 0,
  };
}

/** `count` sets that each hold the only entry of their own document, newer than `age`. */
const others = (count: number, age: number, settlement: DocumentFreshnessSettlement | null) =>
  Array.from({ length: count }, (_, index) =>
    set(age - 1 - index, [[`docs/other-${settlement}-${index}.md`, settlement]]),
  );
const ids = (sets: readonly DocumentFreshnessSuspicionSetV1[]) =>
  new Set(sets.map((item) => item.suspicionSetId));
const openPaths = (sets: readonly DocumentFreshnessSuspicionSetV1[]) =>
  openDocumentFreshnessSuspicions(sets).map((item) => item.document.documentPath);

describe("ADR-0940 retention of suspicion sets", () => {
  it("drops the sets newer ones cover before any other settled set", () => {
    const alone = set(5 * MINUTE, [["docs/alone.md", "confirmed"]]);
    const covered = set(4 * MINUTE, [["docs/a.md", "unresolved"]]);
    const covering = set(3 * MINUTE, [["docs/a.md", "updated"]]);
    const retained = retainDocumentFreshnessSuspicionSets(
      [alone, covered, covering, ...others(BOUND - 2, MINUTE, null)],
      now,
    );
    expect(retained).toMatchObject({ dropped: 1, droppedOpenSuspicions: 0 });
    expect(ids(retained.kept).has(covered.suspicionSetId)).toBe(false);
    expect(ids(retained.kept).has(alone.suspicionSetId)).toBe(true);
  });

  it("never reopens a settled suspicion an older set it keeps still holds open", () => {
    const older = set(3 * MINUTE, [
      ["docs/settled.md", "unresolved"],
      ["docs/open.md", "unresolved"],
    ]);
    const settling = set(2 * MINUTE, [["docs/settled.md", "confirmed"]]);
    const newer = others(BOUND, MINUTE, "updated");
    const retained = retainDocumentFreshnessSuspicionSets([older, settling, ...newer], now);
    expect(retained).toMatchObject({ dropped: 2, droppedOpenSuspicions: 0 });
    expect(openPaths(retained.kept)).toEqual(["docs/open.md"]);
    expect(ids(retained.kept).has(settling.suspicionSetId)).toBe(true);
  });

  it("does not reopen one when the set that settled it reaches 30 days", () => {
    const older = set(40 * DAY, [
      ["docs/settled.md", "unresolved"],
      ["docs/open.md", "unresolved"],
    ]);
    const settling = set(31 * DAY, [["docs/settled.md", "confirmed"]]);
    const expired = set(31 * DAY, [["docs/done.md", "updated"]]);
    const recent = set(29 * DAY, [["docs/recent.md", "updated"]]);
    const held = retainDocumentFreshnessSuspicionSets([older, settling, expired, recent], now);
    expect(held.kept).toEqual([recent, settling, older]);
    expect(held).toMatchObject({ dropped: 0, droppedOpenSuspicions: 0 });
    // Once the older set holds nothing open of its own, both leave together.
    const answered = set(31 * DAY, [["docs/open.md", "updated"]]);
    expect(
      retainDocumentFreshnessSuspicionSets([older, settling, answered, recent], now).kept,
    ).toEqual([recent]);
  });

  it("drops the oldest open set only when nothing answered is left, and counts what was open", () => {
    const oldest = set(3 * MINUTE, [
      ["docs/a.md", "queued"],
      ["docs/b.md", null],
      ["docs/c.md", "updated"],
      ["docs/d.md", "unresolved"],
    ]);
    const settling = set(2 * MINUTE, [["docs/d.md", "confirmed"]]);
    const newer = others(BOUND - 1, MINUTE, null);
    const retained = retainDocumentFreshnessSuspicionSets([oldest, settling, ...newer], now);
    // The confirmation answers `d` of the oldest set, so it stays until that set is gone.
    expect(retained).toMatchObject({ dropped: 1, droppedOpenSuspicions: 2 });
    expect(ids(retained.kept).has(oldest.suspicionSetId)).toBe(false);
    expect(ids(retained.kept).has(settling.suspicionSetId)).toBe(true);
  });

  it("keeps a suspicion queued behind an entry that does not decide it", () => {
    const queued = set(4 * MINUTE, [["docs/a.md", "queued"]]);
    const informational = set(3 * MINUTE, [["docs/a.md", "confirmed", "target_amended"]]);
    const gate = set(2 * MINUTE, [["docs/a.md", null]], "commit_gate");
    const retained = retainDocumentFreshnessSuspicionSets(
      [queued, informational, gate, ...others(BOUND - 2, MINUTE, "updated")],
      now,
    );
    expect(retained.dropped).toBe(1);
    expect(
      queuedDocumentFreshnessSuspicions(retained.kept, now).map((item) => item.suspicionSetId),
    ).toEqual([queued.suspicionSetId]);
  });

  it("keeps an older question a newer one does not ask, and counts it when it has to go", () => {
    const other = set(4 * MINUTE, [["docs/a.md", "queued", "path_changed", "b"]]);
    const same = set(3 * MINUTE, [["docs/a.md", "queued"]]);
    const newest = set(2 * MINUTE, [["docs/a.md", "queued"]]);
    const kept = (open: number) =>
      retainDocumentFreshnessSuspicionSets(
        [other, same, newest, ...others(open, MINUTE, null)],
        now,
      );
    const one = kept(BOUND - 2);
    expect(one).toMatchObject({ dropped: 1, droppedOpenSuspicions: 0 });
    expect(
      queuedDocumentFreshnessSuspicions(one.kept, now).map((item) => item.suspicionSetId),
    ).toEqual([newest.suspicionSetId, other.suspicionSetId]);
    expect(kept(BOUND - 1)).toMatchObject({ dropped: 2, droppedOpenSuspicions: 1 });
  });

  it("keeps the set that settled an older question behind a newer open one", () => {
    const older = set(4 * MINUTE, [
      ["docs/a.md", "queued", "path_changed", "b"],
      ["docs/open.md", "queued"],
    ]);
    const settling = set(3 * MINUTE, [["docs/a.md", "updated"]]);
    const newest = set(2 * MINUTE, [["docs/a.md", "queued"]]);
    const retained = retainDocumentFreshnessSuspicionSets(
      [older, settling, newest, ...others(BOUND - 2, MINUTE, "updated")],
      now,
    );
    expect(retained).toMatchObject({ dropped: 1, droppedOpenSuspicions: 0 });
    expect(
      queuedDocumentFreshnessSuspicions(retained.kept, now).map((item) => item.suspicionSetId),
    ).toEqual([newest.suspicionSetId, older.suspicionSetId]);
  });

  it("keeps the open set of a turn that settled the document in another checkout at that time", () => {
    const settled = set(2 * MINUTE, [["docs/a.md", "updated"]]);
    const left = set(2 * MINUTE, [["docs/a.md", "unresolved"]]);
    const newer = others(BOUND - 1, MINUTE, null);
    for (const turn of [
      [settled, left],
      [left, settled],
    ]) {
      const retained = retainDocumentFreshnessSuspicionSets([...turn, ...newer], now);
      expect(retained).toMatchObject({ dropped: 1, droppedOpenSuspicions: 0 });
      expect(ids(retained.kept).has(left.suspicionSetId)).toBe(true);
    }
  });

  it("drops a set that found nothing by its age, not before older settled ones", () => {
    const older = set(2 * MINUTE, [["docs/a.md", "updated"]]);
    const foundNothing = set(1, []);
    const retained = retainDocumentFreshnessSuspicionSets(
      [older, foundNothing, ...others(BOUND - 1, MINUTE, null)],
      now,
    );
    expect(retained.kept).toHaveLength(BOUND);
    expect(ids(retained.kept).has(foundNothing.suspicionSetId)).toBe(true);
  });

  it("answers for every document as before, less only the open suspicions it counts", () => {
    // A fixed linear congruential sequence, so a failure is the same on every run.
    let state = 20261204;
    const pick = (bound: number) => {
      state = (state * 1103515245 + 12345) % 2 ** 31;
      return Math.floor((state / 2 ** 31) * bound);
    };
    const settlements = [null, "unresolved", "queued", "updated", "confirmed"] as const;
    const points = ["turn_end", "commit_gate", "resident"] as const;
    let lostOpen = 0;
    for (const documents of [40, 400, 4000]) {
      const sets = Array.from({ length: 1500 }, () =>
        set(
          pick(45 * 24) * 60 * MINUTE,
          Array.from({ length: pick(4) }, (_, index): Entry => [
            `docs/${pick(documents)}-${index}.md`,
            settlements[pick(settlements.length)]!,
            pick(5) === 0 ? "target_amended" : "path_changed",
            ["a", "b", "c"][pick(3)]!,
          ]),
          points[pick(points.length)],
        ),
      );
      const { kept, dropped, droppedOpenSuspicions } = retainDocumentFreshnessSuspicionSets(
        sets,
        now,
      );
      expect(kept.length).toBeLessThanOrEqual(BOUND);
      expect(kept.length + dropped).toBeLessThanOrEqual(sets.length);
      const openKeys = (from: readonly DocumentFreshnessSuspicionSetV1[]) =>
        new Set(openDocumentFreshnessSuspicions(from).map((item) => item.document.documentPath));
      const queuedKeys = (from: readonly DocumentFreshnessSuspicionSetV1[]) =>
        new Set(
          queuedDocumentFreshnessSuspicions(from, now).map(
            ({ document }) => `${document.documentPath} ${document.reasons[0]!.target}`,
          ),
        );
      for (const keys of [openKeys, queuedKeys]) {
        const before = keys(sets);
        const after = keys(kept);
        expect([...after].filter((key) => !before.has(key))).toEqual([]);
        expect(before.size - after.size).toBeLessThanOrEqual(droppedOpenSuspicions);
      }
      lostOpen += droppedOpenSuspicions;
    }
    expect(lostOpen).toBeGreaterThan(0);
  });
});

describe("ADR-0940 counts of the suspicion store", () => {
  const store = async (content?: object) => {
    const root = await mkdtemp(join(tmpdir(), "lervo-retention-"));
    directories.push(root);
    const path = join(root, ".lervo/state/knowledge/freshness-suspicions/sets.json");
    await mkdir(dirname(path), { recursive: true });
    if (content !== undefined) await writeFile(path, JSON.stringify(content));
    return root;
  };

  it("adds up the sets and the open suspicions each write drops", async () => {
    const root = await store();
    const write = () =>
      updateDocumentFreshnessSuspicionSets(root, now, () => others(BOUND + 88, DAY, null));
    expect((await write()).dropped).toBe(88);
    await write();
    expect(await readDocumentFreshnessSuspicionStore(root)).toMatchObject({
      droppedSetCount: 176,
      droppedOpenSuspicionCount: 176,
      lastDroppedAt: now.toISOString(),
    });
  });

  it.each([
    ["an older version that dropped sets without saying", { sets: [], droppedSetCount: 7 }, null],
    ["an older version that dropped none", { sets: [], droppedSetCount: 0 }, 0],
    [
      "a set it cannot read",
      { sets: [{ later: true }], droppedSetCount: 0, droppedOpenSuspicionCount: 0 },
      null,
    ],
  ])("reads the open suspicions lost from %s", async (_, content, expected) => {
    const root = await store({ schemaVersion: 1, ...content });
    const read = async () =>
      (await readDocumentFreshnessSuspicionStore(root)).droppedOpenSuspicionCount;
    expect(await read()).toBe(expected);
    await updateDocumentFreshnessSuspicionSets(root, now, (sets) => sets);
    expect(await read()).toBe(expected);
  });
});
