import { execFile } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RepositoryCoordinationRecords } from "../src/index.js";

const execute = promisify(execFile);
const temporaryRoots: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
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

/** Writes a record in place, which leaves its directory's modification time as it was. */
async function editedInPlace(
  store: RepositoryCoordinationRecords,
  recordId: string,
  label: string,
) {
  await writeFile(
    resolve(store.home.workspaces, `${recordId}.json`),
    `${JSON.stringify({ label })}\n`,
  );
}

/** Lets the clock pass the time a directory must stand unchanged before its listing is kept. */
function settled() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 5_000);
}

const labels = async (store: RepositoryCoordinationRecords) =>
  (await store.list<{ label: string }>("workspaces")).map((record) => record.value.label);

describe("coordination record listings (pli_e25a5a25)", () => {
  it("lists a settled directory whose entries did not change without reading its records", async () => {
    const store = await records();
    await written(store, WORKSPACE, "first");
    settled();
    expect(await labels(store)).toEqual(["first"]);
    await editedInPlace(store, WORKSPACE, "edited in place");
    // Initializing the home again sets the directory's mode, which changes no record.
    await chmod(store.home.workspaces, 0o700);
    expect(await labels(store)).toEqual(["first"]);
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

  it("keeps no listing of a directory that changed within the settling time", async () => {
    const store = await records();
    await written(store, WORKSPACE, "first");
    expect(await labels(store)).toEqual(["first"]);
    await editedInPlace(store, WORKSPACE, "edited in place");
    expect(await labels(store)).toEqual(["edited in place"]);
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
