import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { canonicalJson, CURRENT_WORKSTREAM_PATH, sha256 } from "@lervo/repository-knowledge";
import type { WorkstreamSnapshot } from "@lervo/schemas";
import { afterEach, beforeEach, expect, it } from "vitest";

import { verifiedCurrentWorkstream } from "../src/workstream-services.js";

/** Reads started at once; each prompt, Stop, and command of a checkout makes one. */
const READERS = 20;
const workstreamId = "wks_0123456789abcdef01234567";

let root = "";
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-recorded-restore-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

type Recorded = { content: string; hash: string; revision: number; previous: string | null };

/** A recorded snapshot of the workstream, whose predecessor is `previous`. */
function recorded(revision: number, objective: string, previous: Recorded | null): Recorded {
  const snapshot: WorkstreamSnapshot = {
    schemaVersion: 1,
    workstreamId,
    revision,
    status: "active",
    title: "Fix the login form",
    objective,
    nextActions: [],
    blockers: [],
    references: [],
    origin: {
      kind: "created",
      sourceArtifactId: null,
      sourceContentHash: null,
      sourcePathDigest: null,
    },
    updatedAt: "2026-12-26T00:00:00.000Z",
  };
  const content = `${canonicalJson(snapshot)}\n`;
  return { content, hash: sha256(content), revision, previous: previous?.hash ?? null };
}

/** The store whose history is `history`, oldest first. */
function storage(history: Recorded[]) {
  const events = history.map((item, index) => ({
    seq: index + 1,
    type: "workstream.snapshot.recorded",
    payload: {
      workstreamId,
      revision: item.revision,
      status: "active",
      changeKind: item.previous === null ? "user_start" : "user_update",
      snapshotArtifactId: `art_${item.hash.slice("sha256:".length)}`,
      snapshotContentHash: item.hash,
      previousSnapshotContentHash: item.previous,
    },
  }));
  const artifacts = new Map(
    history.map((item) => [
      `lervo-cas://sha256/${item.hash.slice("sha256:".length)}`,
      Buffer.from(item.content),
    ]),
  );
  return {
    paths: { repositoryRoot: root },
    events: {
      list: () => [],
      listNewestFirst: ({ limit = 100, beforeSeq = Infinity }) =>
        events
          .filter((event) => event.seq < beforeSeq)
          .reverse()
          .slice(0, limit),
    },
    artifacts: {
      has: async (uri: string) => artifacts.has(uri),
      get: async (uri: string) => artifacts.get(uri)!,
    },
  } as never;
}

const projection = () => resolve(root, CURRENT_WORKSTREAM_PATH);

async function hold(content: string) {
  await mkdir(dirname(projection()), { recursive: true });
  await writeFile(projection(), content);
}

it("moves a checkout forward for every one of many reads at once", async () => {
  const first = recorded(1, "Accept a long password.", null);
  const second = recorded(2, "Accept a very long password.", first);
  await hold(first.content);

  const store = storage([first, second]);
  const read = await Promise.all(
    Array.from({ length: READERS }, () => verifiedCurrentWorkstream(store)),
  );

  expect(read.map((snapshot) => snapshot?.revision)).toEqual(Array(READERS).fill(2));
  expect(await readFile(projection(), "utf8")).toBe(second.content);
  expect(await readdir(dirname(projection()))).toEqual(["current.json"]);
});

it("keeps the bytes of a snapshot that lost to another update of its revision", async () => {
  const first = recorded(1, "Accept a long password.", null);
  const lost = recorded(2, "Words only this checkout holds.", first);
  const won = recorded(2, "Accept a very long password.", first);
  const next = recorded(3, "Accept any password.", won);
  await hold(lost.content);

  await expect(verifiedCurrentWorkstream(storage([first, lost, won, next]))).rejects.toMatchObject({
    code: "workstream_projection_diverged",
  });
  expect(await readFile(projection(), "utf8")).toBe(lost.content);
});

it("answers with the snapshot it restored when another reader restores a newer one", async () => {
  const first = recorded(1, "Accept a long password.", null);
  const second = recorded(2, "Accept a very long password.", first);
  const third = recorded(3, "Accept any password.", second);

  // Both readers start behind; one sees the third snapshot recorded, the other not yet.
  for (let round = 0; round < READERS; round += 1) {
    await hold(first.content);
    const [older, newer] = await Promise.all([
      verifiedCurrentWorkstream(storage([first, second])),
      verifiedCurrentWorkstream(storage([first, second, third])),
    ]);
    expect([older?.revision, newer?.revision]).toEqual([2, 3]);
  }
});
