import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import {
  applyDurableKnowledgeOperations,
  sha256,
  type KnowledgeMaterializationCheckpoint,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  effectBackupUndoCommand,
  restoreEffectBackup,
  takeEffectBackup,
} from "../src/effect-backup.js";
import { backupsRoot, readManifest } from "../src/effect-backup-manifest.js";
import { applyWorkingTreeEffect } from "../src/working-tree-effect.js";

const PAGE = ".lervo/knowledge/person/page.txt";
const OTHER = ".lervo/knowledge/person/other.txt";
const NEW = ".lervo/knowledge/person/new.txt";
const [BEFORE, AFTER, SAVED] = ["before\n", "after\n", "a person's save\n"];
const WRITES = new Map([PAGE, OTHER, NEW].map((path) => [path, sha256(AFTER)]));
const notice = { effect: "knowledge_migration", planId: "kplan_fixture", reason: "r" } as const;

let root: string;
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-effect-save-"));
  execFileSync("git", ["init", "--quiet", root]);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_effectsave" }));
  await save(PAGE, BEFORE);
  await save(OTHER, BEFORE);
});
afterEach(() => rm(root, { recursive: true, force: true }));

const at = (path: string) => readFile(resolve(root, path), "utf8");

async function save(path: string, content = SAVED): Promise<void> {
  const target = resolve(root, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(`${target}.tmp`, content);
  await rename(`${target}.tmp`, target);
}

async function backup() {
  const [backupId] = await readdir(backupsRoot(root));
  return readManifest(root, backupId!);
}

async function failureOf(effect: Promise<unknown>): Promise<{ backupId: string; message: string }> {
  const error = await effect.then(
    () => expect.unreachable("The effect did not fail."),
    (cause: Error) => cause,
  );
  return { backupId: (await backup()).backupId, message: error.message };
}

/** What a person does with the backup an error names: move the save away, then restore. */
async function expectBackupGivesBack(path: string): Promise<void> {
  const { backupId } = await backup();
  await rename(resolve(root, path), resolve(root, "my-save.txt"));
  await restoreEffectBackup({ repositoryRoot: root, backupId });
  expect(await at(path)).toBe(BEFORE);
  expect(await at("my-save.txt")).toBe(SAVED);
}

/** The real durable write inside the effect, with one action at a checkpoint of it. */
function applyTransaction(at: KnowledgeMaterializationCheckpoint, act: () => Promise<unknown>) {
  const text = { ownership: "user", mediaType: "text/plain", content: AFTER } as const;
  const update = {
    action: "update",
    ...text,
    expectedCurrentHash: sha256(BEFORE),
    desiredHash: sha256(AFTER),
  } as const;
  return applyWorkingTreeEffect({
    repositoryRoot: root,
    writes: WRITES,
    notice,
    apply: (onWritesKept) =>
      applyDurableKnowledgeOperations({
        repositoryRoot: root,
        onWritesKept,
        projectId: "prj_effectsave",
        planId: `ksmat_${"a".repeat(24)}`,
        operations: [
          { path: PAGE, ...update },
          { path: OTHER, ...update },
          { path: NEW, action: "create", ...text, desiredHash: sha256(AFTER) },
        ],
        receipt: { ok: true },
        recordApplied: () => undefined,
        failureInjector: async (checkpoint) => {
          if (checkpoint === at) await act();
          return undefined;
        },
      }),
  });
}

/** An effect without a transaction of its own: it writes every path, then runs one action. */
function applyPlain(act: () => Promise<unknown>) {
  return applyWorkingTreeEffect({
    repositoryRoot: root,
    writes: WRITES,
    notice,
    apply: async (onWritesKept) => {
      for (const path of WRITES.keys()) await save(path, AFTER);
      onWritesKept();
      await act();
    },
  });
}

const fail = () => {
  throw Object.assign(new Error("The effect stopped."), { code: "fixture_stopped" });
};

describe("a person's save while an effect runs", () => {
  it("stays when the durable write refuses it at the start", async () => {
    await expect(applyTransaction("staged", () => save(PAGE))).rejects.toMatchObject({
      code: "knowledge_plan_stale",
      message: expect.stringContaining(`${PAGE}.`),
    });
    expect([await at(PAGE), await at(OTHER)]).toEqual([SAVED, BEFORE]);
    await expect(at(NEW)).rejects.toMatchObject({ code: "ENOENT" });
    await expectBackupGivesBack(PAGE);
  });

  it("stays when a later step of the durable write fails after the page was replaced", async () => {
    const act = async () => {
      await save(PAGE);
      fail();
    };
    const { backupId, message } = await failureOf(applyTransaction("published:1", act));
    expect(message).toContain(PAGE);
    expect(message).toContain(effectBackupUndoCommand(backupId, root));
    expect([await at(PAGE), await at(OTHER)]).toEqual([SAVED, BEFORE]);
    await expectBackupGivesBack(PAGE);
  });

  it("keeps the backup when the effect undoes its other paths from it", async () => {
    const act = async () => {
      await save(PAGE);
      fail();
    };
    const { backupId, message } = await failureOf(applyPlain(act));
    expect(message).toContain(effectBackupUndoCommand(backupId, root));
    await expectBackupGivesBack(PAGE);
  });

  it("does not keep the backup when only a new page was saved over", async () => {
    const act = async () => {
      await save(NEW);
      fail();
    };
    await expect(applyTransaction("published:2", act)).rejects.toThrow(NEW);
    expect(await at(NEW)).toBe(SAVED);
    expect(await readdir(backupsRoot(root))).toEqual([]);
  });

  it("keeps the backup when the page cannot be read after the failure", async () => {
    const act = async () => {
      await rm(resolve(root, PAGE));
      await mkdir(resolve(root, PAGE));
      fail();
    };
    await expect(applyTransaction("published:1", act)).rejects.toThrow();
    expect((await backup()).entries.some(({ path }) => path.endsWith(PAGE))).toBe(true);
  });

  it("keeps the backup and names it when Lervo cannot read which files it covers", async () => {
    let backupId = "";
    const act = async () => {
      ({ backupId } = await backup());
      await writeFile(resolve(backupsRoot(root), backupId, "manifest.json"), "{");
      fail();
    };
    const error = await applyTransaction("staged", act).then(
      () => expect.unreachable("The effect did not fail."),
      (cause: Error) => cause,
    );
    expect(error.message).toContain(backupId);
    expect(await readdir(backupsRoot(root))).toEqual([backupId]);
  });

  it("stays when an editor had the page open since before the write", async () => {
    const handle = await open(resolve(root, PAGE), "r+");
    const act = async () => {
      await handle.truncate();
      await handle.writeFile(SAVED);
      await handle.close();
      fail();
    };
    await expect(applyTransaction("staged", act)).rejects.toThrow(PAGE);
    expect(await at(PAGE)).toBe(SAVED);
  });

  it("stays, and only the other paths go back, when the effect cannot undo itself", async () => {
    const failed = applyPlain(async () => {
      await save(NEW);
      fail();
    });
    await expect(failed).rejects.toMatchObject({
      code: "fixture_stopped",
      message: `The effect stopped. 1 path(s) hold a save made meanwhile, so Lervo left them as they are: ${NEW}.`,
    });
    expect([await at(PAGE), await at(OTHER), await at(NEW)]).toEqual([BEFORE, BEFORE, SAVED]);
  });

  it("is not taken for Lervo's bytes when it lands before the backup is sealed", async () => {
    await applyPlain(() => save(PAGE));
    const { backupId } = await backup();
    await expect(restoreEffectBackup({ repositoryRoot: root, backupId })).rejects.toMatchObject({
      code: "restore_conflict",
    });
    expect(await at(PAGE)).toBe(SAVED);
  });
});

describe("another process that lands the planned bytes while an effect runs", () => {
  it("keeps them when the durable write is refused before it wrote", async () => {
    const act = async () => {
      await save(PAGE, AFTER);
      await save(NEW, AFTER);
    };
    await expect(applyTransaction("staged", act)).rejects.toMatchObject({
      code: "knowledge_plan_stale",
    });
    expect([await at(PAGE), await at(OTHER), await at(NEW)]).toEqual([AFTER, BEFORE, AFTER]);
    expect(await readdir(backupsRoot(root))).toEqual([]);
  });
});

it("puts back a durable write that failed after it was recorded", async () => {
  const failed = applyTransaction("event_recorded", async () => fail());
  await expect(failed).rejects.toMatchObject({ code: "knowledge_finalization_failed" });
  expect([await at(PAGE), await at(OTHER)]).toEqual([BEFORE, BEFORE]);
  await expect(at(NEW)).rejects.toMatchObject({ code: "ENOENT" });
});

it("puts every path of a failed effect back with its mode, and leaves nothing behind", async () => {
  await chmod(resolve(root, PAGE), 0o600);
  const state = resolve(root, ".lervo/state/knowledge");
  const scratch = async () =>
    (await readdir(state).catch(() => [])).filter((name) => name.startsWith("undo-"));
  await expect(
    applyPlain(async () => {
      await rm(resolve(root, OTHER));
      fail();
    }),
  ).rejects.toMatchObject({ message: "The effect stopped." });
  expect([await at(PAGE), await at(OTHER)]).toEqual([BEFORE, BEFORE]);
  expect((await stat(resolve(root, PAGE))).mode & 0o777).toBe(0o600);
  await expect(at(NEW)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await scratch()).toEqual([]);
  expect((await backup()).state).toBe("restored");
});

it("leaves a link someone put at a written path", async () => {
  await expect(
    applyPlain(async () => {
      await rm(resolve(root, PAGE));
      await symlink("other.txt", resolve(root, PAGE));
      fail();
    }),
  ).rejects.toThrow(PAGE);
  expect(await at(PAGE)).toBe(BEFORE);
  expect(await at(OTHER)).toBe(BEFORE);
});

it("restores by hand a backup whose effect was cut off before one of its files", async () => {
  const files = [PAGE, OTHER].map((path) => resolve(root, path));
  const { backupId } = await takeEffectBackup({
    repositoryRoot: root,
    effect: "working_tree_effect",
    reason: "cut off",
    files,
    writes: new Map(files.map((path) => [path, sha256(AFTER)])),
  });
  await save(PAGE, AFTER);
  await restoreEffectBackup({ repositoryRoot: root, backupId });
  expect([await at(PAGE), await at(OTHER)]).toEqual([BEFORE, BEFORE]);
});

it("restores by hand a backup whose undo was cut off while a file was out of its place", async () => {
  const files = [PAGE, OTHER].map((path) => resolve(root, path));
  const { backupId } = await takeEffectBackup({
    repositoryRoot: root,
    effect: "working_tree_effect",
    reason: "cut off",
    files,
    writes: new Map(files.map((path) => [path, sha256(AFTER)])),
  });
  await save(OTHER, AFTER);
  await rm(resolve(root, PAGE));
  await restoreEffectBackup({ repositoryRoot: root, backupId });
  expect([await at(PAGE), await at(OTHER)]).toEqual([BEFORE, BEFORE]);
});
