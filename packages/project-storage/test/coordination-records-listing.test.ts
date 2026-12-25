import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RepositoryCoordinationRecords } from "../src/index.js";

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return { ...actual, readFile: vi.fn(actual.readFile), rename: vi.fn(actual.rename) };
});

const execute = promisify(execFile);
const temporaryRoots: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  vi.mocked(readFile).mockClear();
  vi.mocked(rename).mockReset();
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function records(): Promise<RepositoryCoordinationRecords> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-coordination-listing-"));
  temporaryRoots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_01234567" }));
  await execute("git", ["-C", root, "init"]);
  return RepositoryCoordinationRecords.open(root);
}

const WORKSPACE = "wks_listing0001";

async function written(store: RepositoryCoordinationRecords, recordId: string, label: string) {
  return store.write({
    collection: "workspaces",
    recordId,
    value: { label },
    expectedContentHash: null,
  });
}

const recordPath = (store: RepositoryCoordinationRecords, recordId: string) =>
  resolve(store.home.workspaces, `${recordId}.json`);

/** Writes a record in place, which leaves its directory's modification time as it was. */
async function editedInPlace(
  store: RepositoryCoordinationRecords,
  recordId: string,
  label: string,
) {
  await writeFile(recordPath(store, recordId), `${JSON.stringify({ label })}\n`);
}

/** Rewrites "first" as "fixed" in the record's own bytes, so its inode and size stay the same. */
async function fixedInPlace(store: RepositoryCoordinationRecords, recordId: string) {
  const path = recordPath(store, recordId);
  await writeFile(path, (await readFile(path, "utf8")).replace('"first"', '"fixed"'));
}

/** How many times the record's bytes were read since the test began. */
const bytesRead = (store: RepositoryCoordinationRecords, recordId: string) =>
  vi.mocked(readFile).mock.calls.filter(([path]) => path === recordPath(store, recordId)).length;

/** Lets the clock pass the time a directory must stand unchanged before its listing is kept. */
function settled() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 5_000);
}

const labels = async (store: RepositoryCoordinationRecords) =>
  (await store.list<{ label: string }>("workspaces")).map((record) => record.value.label);

describe("coordination record listings (pli_e25a5a25)", () => {
  it("reads a settled record's bytes once while its file is unchanged", async () => {
    const store = await records();
    await written(store, WORKSPACE, "first");
    settled();
    expect(await labels(store)).toEqual(["first"]);
    // Initializing the home again sets the directory's mode, which changes no record.
    await chmod(store.home.workspaces, 0o700);
    expect(await labels(store)).toEqual(["first"]);
    expect(bytesRead(store, WORKSPACE)).toBe(1);
  });

  it("reads a record edited in place again, though its directory did not change", async () => {
    const store = await records();
    await written(store, WORKSPACE, "first");
    settled();
    expect(await labels(store)).toEqual(["first"]);
    await editedInPlace(store, WORKSPACE, "edited in place");
    expect(await labels(store)).toEqual(["edited in place"]);
  });

  it("reads a record edited in place at the same size again, as a read of it does", async () => {
    const store = await records();
    await written(store, WORKSPACE, "first");
    settled();
    expect(await labels(store)).toEqual(["first"]);
    const original = await stat(recordPath(store, WORKSPACE), { bigint: true });
    await fixedInPlace(store, WORKSPACE);
    // Same inode and same size: only the file's change times tell the listing it changed.
    const edited = await stat(recordPath(store, WORKSPACE), { bigint: true });
    expect([edited.ino, edited.size]).toEqual([original.ino, original.size]);
    expect((await store.read("workspaces", WORKSPACE))?.value).toEqual({ label: "fixed" });
    expect(await labels(store)).toEqual(["fixed"]);
  });

  it("reads a record edited in place at the same size with its mtime put back", async () => {
    const store = await records();
    await written(store, WORKSPACE, "first");
    settled();
    expect(await labels(store)).toEqual(["first"]);
    const path = recordPath(store, WORKSPACE);
    const original = await stat(path, { bigint: true });
    const reference = `${path}.reference`;
    await execute("touch", ["-r", path, reference]);
    await fixedInPlace(store, WORKSPACE);
    // Puts the modification time back to the nanosecond, so only the status change time moved.
    await execute("touch", ["-r", reference, path]);
    await rm(reference);
    const edited = await stat(path, { bigint: true });
    expect([edited.ino, edited.size, edited.mtimeNs]).toEqual([
      original.ino,
      original.size,
      original.mtimeNs,
    ]);
    expect(edited.ctimeNs).not.toBe(original.ctimeNs);
    expect((await store.read("workspaces", WORKSPACE))?.value).toEqual({ label: "fixed" });
    expect(await labels(store)).toEqual(["fixed"]);
  });

  it("refuses a kept record whose mode became unsafe, as a read of it does", async () => {
    const store = await records();
    await written(store, WORKSPACE, "first");
    settled();
    expect(await labels(store)).toEqual(["first"]);
    await chmod(recordPath(store, WORKSPACE), 0o644);
    await expect(store.read("workspaces", WORKSPACE)).rejects.toThrow(
      "A repository coordination record is unsafe.",
    );
    await expect(labels(store)).rejects.toThrow("A repository coordination record is unsafe.");
  });

  it("fails on a kept record edited in place into invalid JSON, as a read of it does", async () => {
    const store = await records();
    await written(store, WORKSPACE, "first");
    settled();
    expect(await labels(store)).toEqual(["first"]);
    await writeFile(recordPath(store, WORKSPACE), "{\n");
    await expect(store.read("workspaces", WORKSPACE)).rejects.toThrow("contains invalid JSON");
    await expect(labels(store)).rejects.toThrow("contains invalid JSON");
  });

  it("names the records that do not read and gives the others, when asked for each alone", async () => {
    const store = await records();
    const [cut, open, whole] = ["wks_listing0001", "wks_listing0002", "wks_listing0003"] as const;
    for (const recordId of [cut, open, whole]) await written(store, recordId, recordId);
    const read = async () => {
      const found = await store.listReadable<{ label: string }>("workspaces");
      return [found.records.map(({ record }) => record.value.label), found.unreadable];
    };
    expect(await read()).toEqual([[cut, open, whole], []]);
    await writeFile(recordPath(store, cut), "{");
    if (process.platform !== "win32") await chmod(recordPath(store, open), 0o644);
    expect(await read()).toEqual(
      process.platform === "win32" ? [[open, whole], [cut]] : [[whole], [cut, open]],
    );
    await expect(labels(store)).rejects.toMatchObject({ code: "coordination_home_invalid" });
  });

  it("reads again once a record is written, added, or removed", async () => {
    const store = await records();
    const first = await written(store, WORKSPACE, "first");
    settled();
    expect(await labels(store)).toEqual(["first"]);
    const second = await store.write({
      collection: "workspaces",
      recordId: WORKSPACE,
      value: { label: "second" },
      expectedContentHash: first.contentHash,
    });
    expect(await labels(store)).toEqual(["second"]);
    await written(store, "wks_listing0002", "added");
    expect(await labels(store)).toEqual(["second", "added"]);
    await store.remove({
      collection: "workspaces",
      recordId: WORKSPACE,
      expectedContentHash: second.contentHash,
    });
    expect(await labels(store)).toEqual(["added"]);
  });

  it("keeps no bytes of a record file that changed within the settling time", async () => {
    const store = await records();
    await written(store, WORKSPACE, "first");
    // One second after the file changed, which is inside the settling time whatever the clock's
    // millisecond truncation; the real clock can read earlier than the file's change time.
    const info = await stat(recordPath(store, WORKSPACE), { bigint: true });
    const changedAtNs = info.mtimeNs > info.ctimeNs ? info.mtimeNs : info.ctimeNs;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Number(changedAtNs / 1_000_000n) + 1_000);
    expect(await labels(store)).toEqual(["first"]);
    expect(await labels(store)).toEqual(["first"]);
    expect(bytesRead(store, WORKSPACE)).toBe(2);
  });

  it("gives each call its own values and the hashes a read gives", async () => {
    const store = await records();
    const stored = await written(store, WORKSPACE, "first");
    settled();
    const [listed] = await store.list<{ label: string }>("workspaces");
    listed!.value.label = "changed by a caller";
    expect(await labels(store)).toEqual(["first"]);
    expect(listed!.contentHash).toBe(stored.contentHash);
    expect((await store.read("workspaces", WORKSPACE))?.contentHash).toBe(stored.contentHash);
  });
});

describe("listings that skip settled records (pli_a46381fb)", () => {
  const OTHER = "wks_listing0002";
  const settledFile = (store: RepositoryCoordinationRecords) =>
    resolve(store.home.workspaces, ".settled-records.json");
  const open = async (store: RepositoryCoordinationRecords) =>
    (
      await store.listUnsettled<{ label: string }>(
        "workspaces",
        (value) => value.label === "settled",
      )
    ).map((record) => record.value.label);

  it("reads a settled record's file once, whatever process lists next", async () => {
    const store = await records();
    await written(store, WORKSPACE, "settled");
    await written(store, OTHER, "open");
    expect(await open(store)).toEqual(["open"]);
    // The clock has not passed the settling time, so nothing here comes from the process's memory.
    expect(await open(store)).toEqual(["open"]);
    expect(bytesRead(store, WORKSPACE)).toBe(1);
    expect(bytesRead(store, OTHER)).toBe(2);
    expect(await labels(store)).toEqual(["settled", "open"]);
  });

  it("finds records written, settled and removed after the last listing", async () => {
    const store = await records();
    const first = await written(store, WORKSPACE, "open");
    expect(await open(store)).toEqual(["open"]);
    const last = await store.write({
      collection: "workspaces",
      recordId: WORKSPACE,
      value: { label: "settled" },
      expectedContentHash: first.contentHash,
    });
    await written(store, OTHER, "added");
    expect(await open(store)).toEqual(["added"]);
    await store.remove({
      collection: "workspaces",
      recordId: WORKSPACE,
      expectedContentHash: last.contentHash,
    });
    expect(await open(store)).toEqual(["added"]);
    await written(store, WORKSPACE, "again");
    expect(await open(store)).toEqual(["again", "added"]);
  });

  it.each(["{", '{"schemaVersion":2,"recordIds":["wks_listing0002"]}', '{"schemaVersion":1}'])(
    "reads every record when the kept IDs are unusable: %s",
    async (content) => {
      const store = await records();
      await written(store, WORKSPACE, "settled");
      await written(store, OTHER, "open");
      await writeFile(settledFile(store), content);
      expect(await open(store)).toEqual(["open"]);
      expect(JSON.parse(await readFile(settledFile(store), "utf8"))).toEqual({
        schemaVersion: 1,
        recordIds: [WORKSPACE],
      });
    },
  );
});

describe("a transition a listing may read at any moment (pli_a46381fb)", () => {
  const EVENT = "evt_listing0001";
  const event = { to: "settled" };
  const unsettled = async (store: RepositoryCoordinationRecords) =>
    (
      await store.listUnsettled<{ label: string }>(
        "workspaces",
        (value) => value.label === "settled",
      )
    ).map((record) => record.value.label);
  const settle = (store: RepositoryCoordinationRecords, expectedContentHash: string) =>
    store.writeTransition({
      collection: "workspaces",
      recordId: WORKSPACE,
      value: { label: "settled" },
      expectedContentHash,
      eventId: EVENT,
      event,
    });
  const actualRename = async () =>
    (await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")).rename;

  it("never hides a record whose transition failed, listed after every step of it", async () => {
    const store = await records();
    const first = await written(store, WORKSPACE, "open");
    const move = await actualRename();
    const seen: string[][] = [];
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (String(to).startsWith(store.home.events)) {
        seen.push(await unsettled(store));
        throw new Error("the event was not written");
      }
      await move(from, to);
    });
    await expect(settle(store, first.contentHash)).rejects.toThrow("the event was not written");
    expect(seen).toEqual([["open"]]);
    expect(await unsettled(store)).toEqual(["open"]);
  });

  it("keeps no event of a transition whose record was not written", async () => {
    const store = await records();
    const first = await written(store, WORKSPACE, "open");
    const move = await actualRename();
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (to === recordPath(store, WORKSPACE)) throw new Error("the record was not written");
      await move(from, to);
    });
    await expect(settle(store, first.contentHash)).rejects.toThrow("the record was not written");
    expect(await store.read("events", EVENT)).toBeNull();
    expect(await unsettled(store)).toEqual(["open"]);
    vi.mocked(rename).mockImplementation(move);
    await settle(store, first.contentHash);
    expect(await unsettled(store)).toEqual([]);
  });

  it("takes over the event an interrupted attempt of the same transition left, and no other", async () => {
    const store = await records();
    const first = await written(store, WORKSPACE, "open");
    const left = await store.write({
      collection: "events",
      recordId: EVENT,
      value: { to: "elsewhere" },
      expectedContentHash: null,
    });
    await expect(settle(store, first.contentHash)).rejects.toThrow("changed before apply");
    expect(await unsettled(store)).toEqual(["open"]);
    await store.write({
      collection: "events",
      recordId: EVENT,
      value: event,
      expectedContentHash: left.contentHash,
    });
    await settle(store, first.contentHash);
    expect(await unsettled(store)).toEqual([]);
    expect((await store.read("events", EVENT))?.value).toEqual(event);
  });
});
