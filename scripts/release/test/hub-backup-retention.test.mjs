// The deploy skill's Hub backup keeps only its newest three backups and any retire backup, and never
// touches a backup it did not make (pli_ca101f5a).
import { execFileSync, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

const script = resolve(
  import.meta.dirname,
  "../../../.agents/skills/deploy-lervo-release/scripts/hub-backup.py",
);
const homes = [];
afterEach(async () =>
  Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true }))),
);

async function home() {
  const path = await mkdtemp(resolve(tmpdir(), "lervo-hub-backup-"));
  homes.push(path);
  const state = resolve(path, ".local/state/lervo");
  await mkdir(resolve(state, "hub"), { recursive: true });
  execFileSync("python3", [
    "-I",
    "-c",
    "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute('create table t(x)'); c.commit()",
    resolve(state, "hub/hub.sqlite"),
  ]);
  return { path, state };
}

/** A backup directory with an age in days, so the newest are known. */
async function backup(state, name, ageDays) {
  const dir = resolve(state, name);
  await mkdir(dir, { recursive: true });
  await writeFile(resolve(dir, "hub.sqlite"), "x");
  const at = new Date(Date.now() - ageDays * 86_400_000);
  await utimes(dir, at, at);
}

const run = (path, label) =>
  spawnSync("python3", ["-I", script, label], {
    env: { ...process.env, HOME: path },
    encoding: "utf8",
  });

describe("Hub backup retention", () => {
  it("keeps the newest three of its own backups and every retire backup", async () => {
    const { path, state } = await home();
    for (const [name, age] of [
      ["hub-backup-before-0.70.0", 9],
      ["hub-backup-before-0.71.0", 8],
      ["hub-backup-before-before-retire-20261202", 7],
      ["hub-backup-before-0.72.0", 6],
      ["hub-backup-before-0.73.0", 5],
      ["hub-backup-before-0.74.0", 4],
      ["hub-backup-after-stop-20261202", 10],
      ["backups", 10],
    ])
      await backup(state, name, age);
    const result = run(path, "0.75.0");
    expect(result.status, result.stderr).toBe(0);
    expect((await readdir(state)).sort()).toEqual([
      "backups",
      "hub",
      "hub-backup-after-stop-20261202",
      "hub-backup-before-0.73.0",
      "hub-backup-before-0.74.0",
      "hub-backup-before-0.75.0",
      "hub-backup-before-before-retire-20261202",
    ]);
    expect(result.stdout).toMatch(/^removed hub-backup-before-0\.70\.0$/mu);
  });

  it("removes nothing when the backup fails its integrity check or cannot be made", async () => {
    const { path, state } = await home();
    for (const age of [1, 2, 3, 4]) await backup(state, `hub-backup-before-old-${age}`, age);
    await writeFile(resolve(state, "hub/hub.sqlite"), "not a database");
    const result = run(path, "0.75.0");
    expect(result.status).not.toBe(0);
    expect(
      (await readdir(state)).filter((name) => name.startsWith("hub-backup-before-old-")),
    ).toHaveLength(4);
  });

  it("keeps going after a good backup when an old one can be removed only in part", async () => {
    const { path, state } = await home();
    for (const age of [1, 2, 3, 4]) await backup(state, `hub-backup-before-old-${age}`, age);
    // The oldest backup holds a folder whose entries cannot be removed.
    const locked = resolve(state, "hub-backup-before-old-4", "locked");
    await mkdir(locked);
    await writeFile(resolve(locked, "file"), "x");
    await writeFile(resolve(state, "hub-backup-before-old-4", "loose"), "x");
    await chmod(locked, 0o500);
    // Adding the folder made the backup look new; give it back its age.
    const old = new Date(Date.now() - 4 * 86_400_000);
    await utimes(resolve(state, "hub-backup-before-old-4"), old, old);
    try {
      const result = run(path, "0.75.0");
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toMatch(
        /^partly removed hub-backup-before-old-4 \(.+\); the next run removes the rest$/mu,
      );
      // The locked folder survives the failed removal, whatever else went first.
      expect(await readdir(resolve(state, "hub-backup-before-old-4"))).toContain("locked");
      expect(result.stdout).toMatch(/^removed hub-backup-before-old-3$/mu);
      expect(await readdir(state)).toContain("hub-backup-before-0.75.0");
    } finally {
      await chmod(locked, 0o700);
    }
  });

  it("keeps going after a good backup when the state directory cannot be listed", async () => {
    const { path, state } = await home();
    for (const age of [1, 2, 3, 4]) await backup(state, `hub-backup-before-old-${age}`, age);
    // Write and search but no read: the backup is made, the listing fails.
    await chmod(state, 0o300);
    try {
      const result = run(path, "0.75.0");
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toMatch(/^retention skipped: could not list .+$/mu);
    } finally {
      await chmod(state, 0o700);
    }
    const names = await readdir(state);
    expect(names).toContain("hub-backup-before-0.75.0");
    expect(names.filter((name) => name.startsWith("hub-backup-before-old-"))).toHaveLength(4);
  });

  it("refuses a label that would leave the state directory", async () => {
    const { path } = await home();
    expect(run(path, "../escape").status).not.toBe(0);
  });
});
