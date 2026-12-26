import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import type {
  DocumentFreshnessCandidateV1,
  DocumentFreshnessHold,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  emptyFreshnessCycleState,
  FRESHNESS_CANDIDATE_ROOT,
  FRESHNESS_CYCLE_PATH,
  FRESHNESS_HOLD_ROOT,
  listFreshnessCandidates,
  listFreshnessHolds,
  readFreshnessCandidate,
  readFreshnessCycleState,
  writeFreshnessCandidate,
  writeFreshnessCycleState,
  writeFreshnessHold,
} from "../src/freshness-state-store.js";
import { readSetAsidePrivateRecords } from "../src/private-record-set-aside.js";

// pli_da04f0ef: freshness state that is there and does not read is not absent state.

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-freshness-state-"));
  roots.push(root);
  return root;
}

async function put(root: string, path: string, text: string): Promise<void> {
  await mkdir(dirname(resolve(root, path)), { recursive: true });
  await writeFile(resolve(root, path), text);
}

const bytes = (root: string, path: string) => readFile(resolve(root, path), "utf8");
const kept = (root: string) => readSetAsidePrivateRecords(root, new Date());

const candidateOf = (letter: string) =>
  ({
    schemaVersion: 1,
    candidateId: `kfresh_${letter.repeat(24)}`,
    documentPath: "docs/guide.md",
    state: "generated",
    hunks: [],
    updatedAt: "2026-12-26T00:00:00.000Z",
  }) as unknown as DocumentFreshnessCandidateV1;
const candidatePath = (letter: string) =>
  `${FRESHNESS_CANDIDATE_ROOT}/${letter.repeat(2)}/kfresh_${letter.repeat(24)}.json`;
const holdOf = (digit: string) =>
  ({
    schemaVersion: 1,
    findingDigest: `sha256:${digit.repeat(64)}`,
    documentPath: "docs/guide.md",
    until: "2026-12-27T00:00:00.000Z",
  }) as unknown as DocumentFreshnessHold;
const holdPath = (digit: string) => `${FRESHNESS_HOLD_ROOT}/${digit.repeat(32)}.json`;

describe("the freshness cycle's state", () => {
  it("is empty, with nothing kept, only when there is none", async () => {
    const root = await repository();
    expect(await readFreshnessCycleState(root)).toEqual(emptyFreshnessCycleState());
    expect(await readFreshnessCycleState(root, "set_aside")).toEqual(emptyFreshnessCycleState());
    expect(await kept(root)).toEqual([]);
  });

  it.each([
    ["json", "{broken"],
    ["shape", '{"schemaVersion":9,"budget":{"tokensUsed":5}}'],
  ])("that fails by %s is named to a reader and kept whole by the stage", async (reason, text) => {
    const root = await repository();
    await put(root, FRESHNESS_CYCLE_PATH, text);
    // A reader that only shows it neither calls it empty nor moves it.
    await expect(readFreshnessCycleState(root)).rejects.toMatchObject({
      code: "freshness_state_unreadable",
      message: expect.stringContaining(
        `${FRESHNESS_CYCLE_PATH} is there and did not read (${reason})`,
      ),
    });
    expect(await bytes(root, FRESHNESS_CYCLE_PATH)).toBe(text);
    expect(await readFreshnessCycleState(root, "set_aside")).toEqual(emptyFreshnessCycleState());
    const [record, ...rest] = await kept(root);
    expect(rest).toEqual([]);
    expect(record).toMatchObject({ path: FRESHNESS_CYCLE_PATH, reason });
    await writeFreshnessCycleState(root, emptyFreshnessCycleState());
    expect(await bytes(root, record!.keptAt)).toBe(text);
  });

  it.skipIf(process.getuid?.() === 0)("that no permission opens is kept too", async () => {
    const root = await repository();
    await put(root, FRESHNESS_CYCLE_PATH, JSON.stringify(emptyFreshnessCycleState()));
    await chmod(resolve(root, FRESHNESS_CYCLE_PATH), 0o000);
    await expect(readFreshnessCycleState(root)).rejects.toMatchObject({
      code: "freshness_state_unreadable",
    });
    expect(await readFreshnessCycleState(root, "set_aside")).toEqual(emptyFreshnessCycleState());
    expect(await kept(root)).toEqual([
      expect.objectContaining({ path: FRESHNESS_CYCLE_PATH, reason: "access" }),
    ]);
  });

  it("reads back what a cycle wrote, past the old bound of 512 KiB", async () => {
    const root = await repository();
    const state = {
      ...emptyFreshnessCycleState(),
      firstSeen: Object.fromEntries(
        Array.from({ length: 8_000 }, (_, index) => [
          `sha256:${index.toString(16).padStart(64, "0")}`,
          "2026-12-26T00:00:00.000Z",
        ]),
      ),
    };
    await writeFreshnessCycleState(root, state);
    expect((await bytes(root, FRESHNESS_CYCLE_PATH)).length).toBeGreaterThan(512 * 1024);
    expect(await readFreshnessCycleState(root, "set_aside")).toEqual(state);
    expect(await kept(root)).toEqual([]);
  });
});

describe("one candidate or hold that does not read", () => {
  it("fails a list that only shows them, and is kept whole by the stage's list", async () => {
    const root = await repository();
    await writeFreshnessCandidate(root, candidateOf("a"));
    await writeFreshnessHold(root, holdOf("1"));
    await put(root, candidatePath("b"), "{broken");
    await put(root, holdPath("2"), "{broken hold");
    const unreadable = (path: string) => ({
      code: "freshness_state_unreadable",
      message: expect.stringContaining(path),
    });
    await expect(listFreshnessCandidates(root)).rejects.toMatchObject(
      unreadable(candidatePath("b")),
    );
    await expect(listFreshnessHolds(root)).rejects.toMatchObject(unreadable(holdPath("2")));
    await expect(readFreshnessCandidate(root, candidateOf("b").candidateId)).rejects.toMatchObject(
      unreadable(candidatePath("b")),
    );
    expect(await kept(root)).toEqual([]);
    expect(await listFreshnessCandidates(root, "set_aside")).toEqual([candidateOf("a")]);
    expect(await listFreshnessHolds(root, "set_aside")).toEqual([holdOf("1")]);
    const records = await kept(root);
    expect(records.map(({ path }) => path).sort()).toEqual([candidatePath("b"), holdPath("2")]);
    const text = Object.fromEntries(
      await Promise.all(records.map(async (item) => [item.path, await bytes(root, item.keptAt)])),
    );
    expect(text).toEqual({ [candidatePath("b")]: "{broken", [holdPath("2")]: "{broken hold" });
  });

  it("does not read a candidate that names another than its file does", async () => {
    const root = await repository();
    const text = JSON.stringify(candidateOf("a"));
    await put(root, candidatePath("b"), text);
    await expect(readFreshnessCandidate(root, candidateOf("b").candidateId)).rejects.toMatchObject({
      code: "freshness_state_unreadable",
      message: expect.stringContaining(`${candidatePath("b")} is there and did not read (shape)`),
    });
    expect(await listFreshnessCandidates(root, "set_aside")).toEqual([]);
    const [record, ...rest] = await kept(root);
    expect(rest).toEqual([]);
    expect(record).toMatchObject({ path: candidatePath("b"), reason: "shape" });
    expect(await bytes(root, record!.keptAt)).toBe(text);
  });

  it("is kept aside, never written over, when its own next write comes first", async () => {
    const root = await repository();
    await put(root, candidatePath("a"), "{broken");
    await put(root, holdPath("1"), "{broken hold");
    await writeFreshnessCandidate(root, candidateOf("a"));
    await writeFreshnessHold(root, holdOf("1"));
    expect(await readFreshnessCandidate(root, candidateOf("a").candidateId)).toEqual(
      candidateOf("a"),
    );
    const records = await kept(root);
    expect(await Promise.all(records.map((item) => bytes(root, item.keptAt)))).toEqual(
      expect.arrayContaining(["{broken", "{broken hold"]),
    );
    expect(records).toHaveLength(2);
  });
});
