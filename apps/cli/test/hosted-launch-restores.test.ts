import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { noteHostedLaunchRestore, unseenSetAsideReports } from "../src/hosted-launch-restores.js";
import { SET_ASIDE_FILE_LIMIT, unreadFile } from "../src/hosted-launch-set-aside.js";

// Files set aside within one tick of the host's file clock have equal times, as on Linux.
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    lstat: async (path: string) =>
      Object.assign(await fs.lstat(path), { ctime: new Date("2026-12-23T00:00:00.000Z") }),
  };
});

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it("keeps the note of every kept file, and no other, when the files' times are equal", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-restores-"));
  roots.push(root);
  const records = resolve(root, "hosted-launches.json");
  for (let index = 0; index < SET_ASIDE_FILE_LIMIT * 2; index += 1) {
    await rm(records, { force: true });
    await writeFile(records, `{"torn":${index}`);
    const kept = await (await unreadFile(records)).setAside();
    await noteHostedLaunchRestore(records, kept, {
      restored: index,
      maybeLost: 0,
      named: [],
      mayMissMore: false,
    });
    const reports = await unseenSetAsideReports(records);
    expect(reports.filter(({ restore }) => restore === null)).toEqual([]);
    const { notes } = JSON.parse(
      await readFile(resolve(root, "hosted-launch-restores.json"), "utf8"),
    ) as { notes: { file: string }[] };
    expect(notes.map(({ file }) => file).sort()).toEqual(
      reports.map(({ path }) => basename(path)).sort(),
    );
  }
  expect(await unseenSetAsideReports(records)).toHaveLength(SET_ASIDE_FILE_LIMIT);
});
