import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import {
  openProjectStorage,
  openReadOnlyProjectStorage,
  type ProjectStorage,
} from "@lervo/project-storage";
import {
  applyWorkstreamStartPlan,
  canonicalJson,
  createWorkstreamStartPlan,
  CURRENT_WORKSTREAM_PATH,
  sha256,
} from "@lervo/repository-knowledge";
import type { WorkstreamSnapshot } from "@lervo/schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readHealthWorkstream } from "../src/repository-health-workstream.js";
import {
  inspectRecordedWorkstream,
  recordedCurrentWorkstream,
} from "../src/workstream-first-history.js";
import { workstreamSnapshotRecorder } from "../src/workstream-recording.js";
import { inspectCurrentWorkstream } from "../src/workstream-services.js";
import { initializeCheckout } from "./node-root-move-store-fixture.js";

/** Reads started at once; each prompt, Stop, and command of a checkout makes one. */
const READERS = 20;
const run = promisify(execFile);
const projectId = "prj_firsthistory1";
const workstreamId = "wks_0123456789abcdef01234567";

let base = "";
let root = "";
const opened: ProjectStorage[] = [];
beforeEach(async () => {
  base = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-first-history-")));
  root = resolve(base, "checkout");
  await mkdir(root);
  await initializeCheckout(root, projectId);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(opened.splice(0).map((storage) => storage.close()));
  await rm(base, { recursive: true, force: true });
});

async function open(): Promise<ProjectStorage> {
  const storage = await openProjectStorage(root);
  opened.push(storage);
  return storage;
}

function snapshotContent(change: Partial<WorkstreamSnapshot> = {}): string {
  const snapshot: WorkstreamSnapshot = {
    schemaVersion: 1,
    workstreamId,
    revision: 3,
    status: "active",
    title: "Fix the login form",
    objective: "Make the login form accept a long password.",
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
    ...change,
  };
  return `${canonicalJson(snapshot)}\n`;
}

const projection = (checkout = root) => resolve(checkout, CURRENT_WORKSTREAM_PATH);

async function hold(content: string, checkout = root): Promise<void> {
  await mkdir(dirname(projection(checkout)), { recursive: true });
  await writeFile(projection(checkout), content);
}

const recorded = (storage: ProjectStorage) =>
  storage.events.list({ types: ["workstream.snapshot.recorded"], limit: 1000 });

/** An origin whose artifact this store never had. */
const migrated = (content: string): WorkstreamSnapshot["origin"] => {
  const hash = sha256(content);
  return {
    kind: "legacy_handoff",
    sourceArtifactId: `art_${hash.slice("sha256:".length)}`,
    sourceContentHash: hash,
    sourcePathDigest: sha256("HANDOFF.md"),
  } as WorkstreamSnapshot["origin"];
};

describe("a checkout whose store has no history of its workstream", () => {
  it("records the file's exact bytes once, however many reads find it at once", async () => {
    const content = snapshotContent();
    await hold(content);
    const stores = await Promise.all([open(), open(), open(), open()]);

    const read = await Promise.all(
      Array.from({ length: READERS }, (_, index) =>
        inspectRecordedWorkstream(stores[index % stores.length]!),
      ),
    );

    // A read that found the checkout held names the case; the history itself is recorded once.
    for (const { snapshot, problem } of read)
      expect(problem?.code ?? snapshot?.revision).toBeOneOf([3, "workstream_history_missing"]);
    const events = recorded(stores[0]!);
    expect(events).toHaveLength(1);
    const hash = sha256(content);
    expect(events[0]).toMatchObject({
      actor: { kind: "system" },
      payload: {
        workstreamId,
        revision: 3,
        status: "active",
        changeKind: "checkout_projection_import",
        snapshotContentHash: hash,
        snapshotArtifactId: `art_${hash.slice("sha256:".length)}`,
        previousSnapshotContentHash: null,
        sourceArtifactId: null,
        sourceContentHash: null,
      },
    });
    expect((await recordedCurrentWorkstream(stores[0]!))?.revision).toBe(3);
    expect(await readFile(projection(), "utf8")).toBe(content);
  });

  it("records one of two checkouts and keeps the bytes of the other", async () => {
    const other = resolve(base, "other");
    await mkdir(other);
    const [ours, theirs] = [snapshotContent(), snapshotContent({ revision: 5 })];
    await hold(ours);
    await hold(theirs, other);
    const storage = await open();

    const read = await Promise.all([
      inspectRecordedWorkstream(storage, root),
      inspectRecordedWorkstream(await open(), other),
    ]);

    expect(recorded(storage)).toHaveLength(1);
    expect(read.filter(({ snapshot }) => snapshot !== null)).toHaveLength(1);
    expect(read.map(({ problem }) => problem?.code).filter(Boolean)).toEqual([
      "workstream_projection_unrecorded",
    ]);
    expect(await readFile(projection(), "utf8")).toBe(ours);
    expect(await readFile(projection(other), "utf8")).toBe(theirs);
  });

  it("follows a history another checkout recorded and moved on in between", async () => {
    const content = snapshotContent();
    const newer = snapshotContent({ revision: 4, title: "Fix the whole login form" });
    await hold(content);
    const other = resolve(base, "other");
    await mkdir(other);
    await hold(content, other);
    const storage = await open();
    const elsewhere = await open();
    const put = storage.artifacts.put.bind(storage.artifacts);
    vi.spyOn(storage.artifacts, "put").mockImplementationOnce(async (bytes) => {
      expect((await recordedCurrentWorkstream(elsewhere, other))?.revision).toBe(3);
      await workstreamSnapshotRecorder({
        storage: elsewhere,
        actor: { kind: "user", provider: null },
        operation: "update",
      })(
        {
          schemaVersion: 1,
          type: "workstream.snapshot.recorded",
          operation: "user_update",
          planId: "kwplan_newer",
          projectId,
          workstreamId,
          revision: 4,
          status: "active",
          snapshotContentHash: sha256(newer),
          previousSnapshotContentHash: sha256(content),
          appliedAt: "2026-12-26T00:00:00.000Z",
        },
        newer,
      );
      return put(bytes);
    });

    expect((await recordedCurrentWorkstream(storage))?.revision).toBe(4);
    expect(recorded(storage).map((event) => event.payload.revision)).toEqual([3, 4]);
    expect(await readFile(projection(), "utf8")).toBe(newer);
  });

  it("only names the case in a read-only store", async () => {
    const content = snapshotContent();
    await hold(content);
    await (await open()).close();
    const storage = await openReadOnlyProjectStorage(root);
    opened.push(storage);

    for (const inspect of [inspectRecordedWorkstream, inspectCurrentWorkstream])
      expect((await inspect(storage)).problem?.code).toBe("workstream_history_missing");
    expect(recorded(storage)).toEqual([]);
    expect(await readFile(projection(), "utf8")).toBe(content);
  });

  it("records nothing when the history is in the registered repository's store", async () => {
    const git = (cwd: string, ...args: string[]) =>
      run("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=T", ...args], { cwd });
    await git(root, "init", "-q", "--initial-branch", "main");
    await git(root, "commit", "-q", "--allow-empty", "-m", "base");
    const linked = resolve(base, "linked");
    await git(root, "worktree", "add", "-q", "--detach", linked);
    await initializeCheckout(linked, projectId);
    await hold(snapshotContent(), linked);
    const storage = await openProjectStorage(linked);
    opened.push(storage);

    await expect(recordedCurrentWorkstream(storage)).rejects.toMatchObject({
      code: "workstream_history_elsewhere",
    });
    expect(recorded(storage)).toEqual([]);
  });

  it("accepts an origin artifact that did not come, but not an altered one", async () => {
    await hold(snapshotContent({ origin: migrated("# Handoff\n") }));
    const storage = await open();

    expect((await recordedCurrentWorkstream(storage))?.revision).toBe(3);
    expect(await readHealthWorkstream(storage)).toMatchObject({ coverage: "current" });

    vi.spyOn(storage.artifacts, "has").mockResolvedValue(true);
    const get = storage.artifacts.get.bind(storage.artifacts);
    const origin = sha256("# Handoff\n").slice("sha256:".length);
    vi.spyOn(storage.artifacts, "get").mockImplementation(async (uri) =>
      uri.endsWith(origin) ? Buffer.from("# Altered\n") : get(uri),
    );
    await expect(recordedCurrentWorkstream(storage)).rejects.toMatchObject({
      code: "workstream_origin_missing",
    });
  });

  it.each(["artifact", "event"] as const)(
    "names a failed %s write, leaves the file, and records at the next read",
    async (failing) => {
      const content = snapshotContent();
      await hold(content);
      const storage = await open();
      const failure = new Error("The disk is full.");
      if (failing === "artifact") vi.spyOn(storage.artifacts, "put").mockRejectedValueOnce(failure);
      else
        vi.spyOn(storage.events, "transact").mockImplementationOnce(() => {
          throw failure;
        });

      await expect(recordedCurrentWorkstream(storage)).rejects.toMatchObject({
        code: "workstream_history_not_recorded",
        cause: failure,
      });
      expect(recorded(storage)).toEqual([]);
      expect(await readFile(projection(), "utf8")).toBe(content);

      expect((await recordedCurrentWorkstream(storage))?.revision).toBe(3);
      expect(recorded(storage)).toHaveLength(1);
    },
  );

  it("waits for the recovery of a write that was cut off", async () => {
    await hold(snapshotContent());
    const transaction = resolve(root, ".lervo/state/knowledge/materialization-transaction");
    await mkdir(transaction, { recursive: true });
    const storage = await open();

    await expect(recordedCurrentWorkstream(storage)).rejects.toMatchObject({
      code: "workstream_history_missing",
    });
    expect(recorded(storage)).toEqual([]);

    await rm(transaction, { recursive: true });
    expect((await recordedCurrentWorkstream(storage))?.revision).toBe(3);
  });
});

describe("a read while `workstream start` has written its file but not its event", () => {
  async function startWith(storage: ProjectStorage, beforeEvent: () => Promise<void>) {
    const plan = await createWorkstreamStartPlan({
      repositoryRoot: root,
      projectId,
      draft: {
        schemaVersion: 1,
        status: "active",
        title: "Fix the login form",
        objective: "Make the login form accept a long password.",
        nextActions: [],
        blockers: [],
        references: [],
        pendingDecisions: [],
        pendingApprovals: [],
        updatedAt: "2026-12-26T00:00:00.000Z",
      },
    });
    const record = workstreamSnapshotRecorder({
      storage,
      actor: { kind: "user", provider: null },
      operation: "start",
    });
    return applyWorkstreamStartPlan({
      plan,
      now: new Date(),
      recordApplied: async (receipt, content) => {
        await beforeEvent();
        await record(receipt, content);
      },
    });
  }

  it("leaves the first event to the start", async () => {
    const storage = await open();
    const reader = await open();
    await startWith(storage, async () => {
      expect(await readFile(projection(), "utf8")).toContain("Fix the login form");
      expect((await inspectRecordedWorkstream(reader)).problem?.code).toBe(
        "workstream_history_missing",
      );
    });

    expect(recorded(storage).map((event) => event.payload.changeKind)).toEqual(["user_start"]);
    expect((await recordedCurrentWorkstream(reader))?.revision).toBe(1);
  });

  it("records nothing of a start that failed and was undone", async () => {
    const storage = await open();
    const reader = await open();
    await expect(
      startWith(storage, async () => {
        await inspectRecordedWorkstream(reader);
        throw new Error("The event could not be appended.");
      }),
    ).rejects.toThrow();

    expect(await recordedCurrentWorkstream(reader)).toBeNull();
    expect(recorded(storage)).toEqual([]);
  });
});
