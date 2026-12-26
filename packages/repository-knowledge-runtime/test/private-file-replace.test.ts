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
import { pruneLeftPrivateWrites, replacePrivateFile } from "../src/private-file-replace.js";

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
