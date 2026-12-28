import {
  access,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  applyDurableKnowledgeOperations,
  authorizeCurrentRepositoryDocumentLayout,
  listKeptSaves,
  recoverKnowledgeMaterialization,
  sha256,
  type KnowledgeMaterializationCheckpoint,
} from "../src/index.js";

type Input = Parameters<typeof applyDurableKnowledgeOperations<{ ok: boolean }>>[0];
type Operation = Input["operations"][number];

const PAGE = ".lervo/knowledge/person/page.txt";
const MOVED = ".lervo/knowledge/person/moved.txt";
const LAST = ".lervo/knowledge/person/last.txt";
const BEFORE = "before\n";
const AFTER = "after\n";
const SAVED = "a person's save\n";
let root: string;

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-journal-write-save-"));
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_journalwritesave" }));
  await mkdir(dirname(resolve(root, PAGE)), { recursive: true });
  await writeFile(resolve(root, PAGE), BEFORE);
});
afterEach(() => rm(root, { recursive: true, force: true }));

const text = { ownership: "user", mediaType: "text/plain", content: AFTER } as const;
const bound = { expectedCurrentHash: sha256(BEFORE), desiredHash: sha256(AFTER) };
const update: Operation = { path: PAGE, action: "update", ...text, ...bound };
const create = (path: string): Operation => ({
  path,
  action: "create",
  ...text,
  desiredHash: sha256(AFTER),
});
const remove: Operation = {
  path: PAGE,
  action: "delete",
  expectedCurrentHash: sha256(BEFORE),
};
const move: Operation = {
  path: PAGE,
  destinationPath: MOVED,
  action: "move",
  expectedCurrentHash: sha256(BEFORE),
};

const at = (path: string) => readFile(resolve(root, path), "utf8");
const state = () => resolve(root, ".lervo/state/knowledge");

async function save(path: string, content = SAVED): Promise<void> {
  const target = resolve(root, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(`${target}.tmp`, content);
  await rename(`${target}.tmp`, target);
}

/** Runs one action at a checkpoint, and lets the write go on, fail, or stop as if killed. */
function apply(
  operations: Operation[],
  at?: KnowledgeMaterializationCheckpoint,
  act?: () => Promise<unknown>,
  then?: "interrupt" | "fail",
) {
  return applyDurableKnowledgeOperations({
    repositoryRoot: root,
    projectId: "prj_journalwritesave",
    planId: `ksmat_${"a".repeat(24)}`,
    operations,
    receipt: { ok: true },
    recordApplied: () => undefined,
    failureInjector: async (checkpoint) => {
      if (checkpoint !== at) return undefined;
      await act?.();
      if (then === "fail") throw new Error("injected");
      return then;
    },
  });
}

const namesSave = (path: string) =>
  ` 1 path(s) hold a save made meanwhile, so Lervo left them as they are: ${path}.`;

const recover = (recorded = false) =>
  recoverKnowledgeMaterialization({ repositoryRoot: root, eventRecorded: () => recorded });

async function expectNoTransaction(): Promise<void> {
  await expect(access(resolve(state(), "materialization-transaction"))).rejects.toThrow();
}

/** An editor that opened the page before the write and saves into the same file. */
async function editor() {
  const handle = await open(resolve(root, PAGE), "r+");
  return async () => {
    await handle.truncate();
    await handle.writeFile(SAVED);
    await handle.close();
  };
}

describe("a person's save before the write is recorded", () => {
  it.each([
    ["an update", update, PAGE],
    ["a delete", remove, PAGE],
    ["a move, at the old place", move, PAGE],
    ["a move, at the new place", move, MOVED],
    ["a creation", create(LAST), LAST],
  ])("survives %s that finds it after the original left", async (_, operation, path) => {
    const first = operation.action === "create" ? "staged" : "original_moved:0";
    await expect(apply([operation], first, () => save(path))).rejects.toMatchObject({
      code: "knowledge_plan_stale",
    });
    expect(await at(path)).toBe(SAVED);
    await expectNoTransaction();
  });

  it.each([
    ["an update", update],
    ["a delete", remove],
    ["a move", move],
  ])("goes back to the page when an open editor writes during %s", async (_, operation) => {
    const write = await editor();
    await expect(apply([operation], "original_moved:0", write)).rejects.toMatchObject({
      code: "knowledge_plan_stale",
    });
    expect(await at(PAGE)).toBe(SAVED);
    await expect(access(resolve(root, MOVED))).rejects.toThrow();
    await expectNoTransaction();
  });

  it.each([
    ["an update", update, PAGE],
    ["a creation", create(LAST), LAST],
  ])("stays over what %s published when the write then fails", async (_, operation, path) => {
    await expect(apply([operation], "published:0", () => save(path), "fail")).rejects.toMatchObject(
      { code: "knowledge_apply_failed", message: expect.stringContaining(namesSave(path)) },
    );
    expect(await at(path)).toBe(SAVED);
    await expectNoTransaction();
  });

  it("stays in a file the write had not reached", async () => {
    await expect(
      apply([update, create(LAST)], "original_moved:0", () => save(LAST), "fail"),
    ).rejects.toMatchObject({
      code: "knowledge_apply_failed",
      message: expect.stringContaining(namesSave(LAST)),
    });
    expect(await at(LAST)).toBe(SAVED);
    expect(await at(PAGE)).toBe(BEFORE);
    await expectNoTransaction();
  });

  it("is named at the old place when the moved file was edited before the write failed", async () => {
    await expect(
      apply([move, create(LAST)], "published:0", () => save(MOVED), "fail"),
    ).rejects.toMatchObject({ message: expect.stringContaining(namesSave(PAGE)) });
    expect(await at(PAGE)).toBe(SAVED);
  });

  it("is not claimed when the failed write put every file back", async () => {
    const failed = apply([move, create(LAST)], "published:1", undefined, "fail");
    await expect(failed).rejects.toMatchObject({
      message:
        "Knowledge materialization could not be applied and was rolled back to the original state.",
    });
    expect(await at(PAGE)).toBe(BEFORE);
  });
});

describe("a person's save around a killed write", () => {
  it.each([
    ["an update", update, "original_moved:0", PAGE],
    ["an update", update, "published:0", PAGE],
    ["a delete", remove, "published:0", PAGE],
    ["a move", move, "published:0", PAGE],
    ["a creation", create(LAST), "published:0", LAST],
  ] as const)("survives the recovery of %s cut off at %s", async (_, operation, cut, path) => {
    await expect(
      apply([operation as Operation], cut, undefined, "interrupt"),
    ).rejects.toMatchObject({ code: "knowledge_recovery_required" });
    await save(path);
    expect(await recover()).toMatchObject({ disposition: "rolled_back" });
    expect(await at(path)).toBe(SAVED);
    await expectNoTransaction();
  });

  it("goes back to the old place when the moved file was edited", async () => {
    await expect(apply([move], "published:0", undefined, "interrupt")).rejects.toThrow();
    await save(MOVED);
    await recover();
    expect(await at(PAGE)).toBe(SAVED);
    await expect(access(resolve(root, MOVED))).rejects.toThrow();
  });

  it("survives the cleanup of a recorded write", async () => {
    await expect(apply([update], "event_recorded", undefined, "interrupt")).rejects.toThrow();
    await save(PAGE);
    expect(await recover(true)).toMatchObject({ disposition: "committed_cleanup" });
    expect(await at(PAGE)).toBe(SAVED);
    await expectNoTransaction();
  });
});

describe("a person's save after the write is recorded", () => {
  it.each([
    ["an update", update],
    ["a delete", remove],
  ])("goes back to its page when an open editor writes after %s", async (_, operation) => {
    const write = await editor();
    await expect(apply([operation], "event_recorded", write)).resolves.toEqual({ ok: true });
    expect(await at(PAGE)).toBe(SAVED);
    await expectNoTransaction();
  });

  it("keeps both of two saves and names the place of the older one", async () => {
    const write = await editor();
    const failure = await apply([update], "event_recorded", async () => {
      await write();
      await save(PAGE, "the newer save\n");
    }).then(
      () => null,
      (error: Error & { code: string }) => error,
    );
    expect(failure?.code).toBe("knowledge_finalization_failed");
    expect(await at(PAGE)).toBe("the newer save\n");
    const keptAt = /at (\S+)\.$/u.exec(failure!.message)![1]!;
    expect(await at(keptAt)).toBe(SAVED);
    await expectNoTransaction();
    // The list still names it after another recovery and another write, when no error does.
    await expect(apply([create(LAST)], "event_recorded", undefined, "interrupt")).rejects.toThrow();
    await recover(true);
    const listed = await listKeptSaves(root);
    expect(listed).toEqual([{ path: PAGE, keptAt, since: expect.any(String) as string }]);
    // Finder leaves its own file in a folder the owner opens. It is no save, and it stays behind.
    const folder = resolve(root, keptAt.slice(0, -PAGE.length));
    await writeFile(resolve(folder, ".DS_Store"), "finder");
    await writeFile(resolve(root, dirname(keptAt), ".DS_Store"), "finder");
    expect(await listKeptSaves(root)).toEqual(listed);
    await rm(resolve(root, keptAt));
    expect(await listKeptSaves(root)).toEqual([]);
  });

  it("names every file of a kept folder whose record is missing or unreadable", async () => {
    const folder = ".lervo/state/knowledge/kept-save-norecord";
    await mkdir(resolve(root, folder, "docs"), { recursive: true });
    await writeFile(resolve(root, folder, "docs/guide.md"), SAVED);
    const saved = [{ path: "docs/guide.md", keptAt: `${folder}/docs/guide.md` }];
    expect(await listKeptSaves(root)).toMatchObject(saved);
    for (const record of ["{", '{"schemaVersion":1,"path":"../../outside"}']) {
      await writeFile(resolve(root, folder, ".lervo-kept-save.json"), record);
      expect(await listKeptSaves(root)).toMatchObject(saved);
    }
  });

  it("names the saves of every folder when one folder's record cannot be opened", async () => {
    const state = ".lervo/state/knowledge";
    const folders = ["kept-save-a", "kept-save-b", "kept-save-c"];
    for (const folder of folders) {
      await mkdir(resolve(root, state, folder, "docs"), { recursive: true });
      await writeFile(resolve(root, state, folder, "docs/guide.md"), SAVED);
    }
    // One record is a folder, one may not be read, and the last is whole.
    const record = (folder: string) => resolve(root, state, folder, ".lervo-kept-save.json");
    await mkdir(record("kept-save-a"));
    await writeFile(record("kept-save-b"), "{}", { mode: 0o000 });
    await writeFile(record("kept-save-c"), '{"schemaVersion":1,"path":"docs/guide.md"}');
    expect((await listKeptSaves(root)).map(({ keptAt }) => keptAt)).toEqual(
      folders.map((folder) => `${state}/${folder}/docs/guide.md`),
    );
  });
});

it("keeps the original and the save when a document moved with new links is saved", async () => {
  const [from, to] = ["docs/guide.md", "docs/handbook.md"];
  await mkdir(resolve(root, "docs"), { recursive: true });
  await writeFile(resolve(root, from), "# Guide\n");
  const content = "# Guide\n\nMoved.\n";
  const operation: Operation = {
    path: from,
    destinationPath: to,
    action: "move_update",
    ownership: "user",
    mediaType: "text/markdown",
    content,
    expectedCurrentHash: sha256("# Guide\n"),
    desiredHash: sha256(content),
  };
  const documentLayoutPermit = await authorizeCurrentRepositoryDocumentLayout({
    repositoryRoot: root,
    operations: [operation],
  });
  await expect(
    applyDurableKnowledgeOperations({
      repositoryRoot: root,
      projectId: "prj_journalwritesave",
      planId: `ksmat_${"b".repeat(24)}`,
      operations: [operation],
      documentLayoutPermit,
      receipt: { ok: true },
      recordApplied: async () => {
        await save(to);
        throw new Error("injected");
      },
    }),
  ).rejects.toMatchObject({ code: "knowledge_apply_failed" });
  expect(await at(from)).toBe("# Guide\n");
  expect(await at(to)).toBe(SAVED);
  await expectNoTransaction();
});

describe("an update that writes the bytes its page already holds", () => {
  const same: Operation = { ...update, content: BEFORE, desiredHash: sha256(BEFORE) };
  const original = () => resolve(state(), "materialization-transaction/before-0");

  // The journal names the operation before the move and says published after it. With the original
  // back in its place, these are a kill just before the move and a recovery that was cut off.
  it.each(["original_moved:0", "published:0"] as const)(
    "recovers when its original is in its place and the journal stands at %s",
    async (cut) => {
      await expect(apply([same], cut, undefined, "interrupt")).rejects.toThrow();
      await rename(original(), resolve(root, PAGE));
      expect(await recover()).toMatchObject({ disposition: "rolled_back" });
      expect(await at(PAGE)).toBe(BEFORE);
      await expectNoTransaction();
      await expect(apply([update])).resolves.toEqual({ ok: true });
    },
  );

  it.each(["original_moved:0", "published:0"] as const)(
    "recovers when it was killed at %s",
    async (cut) => {
      await expect(apply([same], cut, undefined, "interrupt")).rejects.toThrow();
      expect(await recover()).toMatchObject({ disposition: "rolled_back" });
      expect(await at(PAGE)).toBe(BEFORE);
      await expectNoTransaction();
    },
  );

  it("still refuses when the page is nowhere", async () => {
    await expect(apply([same], "published:0", undefined, "interrupt")).rejects.toThrow();
    await rm(original());
    await rm(resolve(root, PAGE));
    await expect(recover()).rejects.toMatchObject({ code: "knowledge_rollback_failed" });
  });
});

it("refuses to undo an update whose original is gone", async () => {
  await expect(apply([update], "published:0", undefined, "interrupt")).rejects.toThrow();
  await rm(resolve(state(), "materialization-transaction/before-0"));
  await expect(recover()).rejects.toMatchObject({ code: "knowledge_rollback_failed" });
  expect(await at(PAGE)).toBe(AFTER);
});

it("leaves no folder of its own behind", async () => {
  await apply([update, create(LAST)]);
  expect(await readdir(state()).catch(() => [])).toEqual([]);
});
