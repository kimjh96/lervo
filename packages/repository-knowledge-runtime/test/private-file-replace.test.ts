import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { pruneInstructionCaptureQueue } from "../src/instruction-capture-queue.js";
import { writeLessonComparisonTrial } from "../src/lesson-comparison-store.js";
import { updateSendBackRecord } from "../src/owner-rule-send-back-store.js";
import { pruneLeftPrivateWrites, replacePrivateFile } from "../src/private-file-replace.js";
import { RESIDENT_CYCLE_STATE_PATH, writeResidentCycleState } from "../src/resident-cycle-state.js";

// pli_8bbe11f4: a process killed while it wrote a private record left its file for good.

const WRITING = ".lervo/state/knowledge/writing";
const DAY_MS = 86_400_000;

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-private-replace-"));
  roots.push(root);
  return root;
}

describe("replacing a private file", () => {
  it("leaves only the record, readable by its owner alone", async () => {
    const root = await repository();
    await replacePrivateFile(root, ".lervo/state", "record.json", "one");
    await replacePrivateFile(root, ".lervo/state", "record.json", "two");
    const record = resolve(root, ".lervo/state/record.json");
    expect(await readFile(record, "utf8")).toBe("two");
    expect((await stat(record)).mode & 0o777).toBe(0o600);
    expect(await readdir(resolve(root, WRITING))).toEqual([]);
  });

  it("leaves nothing being written when the record's place cannot be taken", async () => {
    const root = await repository();
    const state = resolve(root, ".lervo/state");
    await mkdir(resolve(state, "knowledge/writing"), { recursive: true });
    await mkdir(resolve(state, "held/record.json/inside"), { recursive: true });
    await expect(
      replacePrivateFile(root, ".lervo/state/held", "record.json", "one"),
    ).rejects.toThrow();
    expect(await readdir(resolve(root, WRITING))).toEqual([]);
  });

  it.each([".lervo/state/held", WRITING])("follows no symbolic link at %s", async (linked) => {
    const root = await repository();
    const outside = await repository();
    await mkdir(resolve(root, linked, ".."), { recursive: true });
    await symlink(outside, resolve(root, linked));
    await expect(
      replacePrivateFile(root, ".lervo/state/held", "record.json", "one"),
    ).rejects.toThrow("private_state_directory_invalid");
    expect(await readdir(outside)).toEqual([]);
  });

  it("removes what a killed write left a day ago in the capture cycle's cleanup", async () => {
    const root = await repository();
    await pruneLeftPrivateWrites(root, new Date());
    await replacePrivateFile(root, ".lervo/state", "record.json", "whole");
    const now = new Date();
    const old = new Date(now.getTime() - DAY_MS);
    await writeFile(resolve(root, WRITING, "old.tmp"), '{"half":');
    await utimes(resolve(root, WRITING, "old.tmp"), old, old);
    await writeFile(resolve(root, WRITING, "new.tmp"), '{"half":');
    await pruneInstructionCaptureQueue(root, now);
    expect(await readdir(resolve(root, WRITING))).toEqual(["new.tmp"]);
    expect(await readFile(resolve(root, ".lervo/state/record.json"), "utf8")).toBe("whole");
  });
});

// pli_ed23bc96: a store with a writer of its own leaves drafts no cleanup knows of.
describe("the stores that write through it", () => {
  const at = "2026-12-20T09:00:00.000Z";
  const TRIAL = "trial-20261220-aaaaaaaa";
  const stores = [
    {
      store: "send-backs",
      write: (root: string) =>
        updateSendBackRecord(
          root,
          { provider: "claude", providerSessionId: "session-1" },
          () => ({
            record: {
              provider: "claude",
              transcriptPath: null,
              checkedTo: 0,
              unchecked: { stretches: 0, bytes: 0 },
              sendBacks: [],
              updatedAt: at,
            },
            result: undefined,
          }),
          { waitMs: 5_000 },
        ),
    },
    {
      store: "lesson comparison",
      write: (root: string) =>
        writeLessonComparisonTrial(root, { id: TRIAL, startedAt: at, endsAt: at }),
    },
    {
      store: RESIDENT_CYCLE_STATE_PATH,
      write: (root: string) =>
        writeResidentCycleState(root, {
          schemaVersion: 1,
          fingerprint: null,
          lastCycleAt: at,
          lastResult: "failed",
          idleStreak: 0,
          nextReconcileAt: null,
        }),
    },
  ];

  it.each(stores)("$store drafts nowhere else", async ({ write }) => {
    const root = await repository();
    await write(root);
    expect(await readdir(resolve(root, WRITING))).toEqual([]);
    // Without the shared place there is nowhere left to draft, so the write is refused.
    await rm(resolve(root, WRITING), { recursive: true });
    await writeFile(resolve(root, WRITING), "");
    await expect(write(root)).rejects.toThrow("private_state_directory_invalid");
  });
});
