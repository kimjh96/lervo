import { chmod, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { database, DATABASE_NAME } from "../src/full-cycle-admission-store.js";
import {
  ADMISSION_DATABASE_NAME,
  openAdmissionDatabase,
} from "../src/provider-admission-database.js";

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(resolve(tmpdir(), "lervo-admission-mode-"));
});
afterEach(() => rm(directory, { recursive: true, force: true }));

// Every process of the host opens these many times a minute. An open that changes the file wakes
// whatever watches it, the system's file event service included (pli_c5218330).
describe.each([
  ["the provider admission", ADMISSION_DATABASE_NAME, openAdmissionDatabase],
  ["the full cycle admission", DATABASE_NAME, database],
] as const)("opening %s's database", (_, name, open) => {
  it("leaves the file as it is when it is its owner's alone already", async () => {
    const held = await open(directory);
    try {
      const { ctimeNs } = await stat(resolve(directory, name), { bigint: true });
      (await open(directory)).close();
      expect((await stat(resolve(directory, name), { bigint: true })).ctimeNs).toBe(ctimeNs);
    } finally {
      held.close();
    }
  });

  it("takes the file from everyone else when others may read it", async () => {
    (await open(directory)).close();
    await chmod(resolve(directory, name), 0o644);
    (await open(directory)).close();
    expect((await stat(resolve(directory, name))).mode & 0o777).toBe(0o600);
  });
});

it("keeps one journal beside an earlier release that deletes its own", async () => {
  const write = (db: DatabaseSync, provider: string) =>
    db.prepare("INSERT INTO provider_recoveries VALUES(?, 'sha256:x', 1)").run(provider);
  const journal = `${ADMISSION_DATABASE_NAME}-journal`;
  const current = await openAdmissionDatabase(directory);
  const earlier = new DatabaseSync(resolve(directory, ADMISSION_DATABASE_NAME));
  try {
    write(current, "a");
    const { ino } = await stat(resolve(directory, journal));
    write(current, "b");
    expect((await stat(resolve(directory, journal))).ino).toBe(ino);
    write(earlier, "c");
    expect(await readdir(directory)).not.toContain(journal);
    write(current, "d");
    const rows = earlier.prepare("SELECT provider FROM provider_recoveries ORDER BY 1").all();
    expect(rows).toEqual(["a", "b", "c", "d"].map((provider) => ({ provider })));
  } finally {
    current.close();
    earlier.close();
  }
});
