import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { deniedDirectoryChanges } from "../src/denied-directory-changes.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await chmod(resolve(root, "denied/closed"), 0o700).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

/** A denied directory with a file, a nested file, and a link out to a file outside it. */
async function tree() {
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-denied-walk-")));
  roots.push(root);
  const denied = resolve(root, "denied");
  await mkdir(resolve(denied, "app"), { recursive: true });
  await mkdir(resolve(root, "outside"));
  await writeFile(resolve(root, "outside/secret"), "");
  await writeFile(resolve(denied, "x"), "");
  await writeFile(resolve(denied, "app/y.ts"), "");
  await symlink(resolve(root, "outside"), resolve(denied, "out"));
  return { root, denied };
}

describe("deniedDirectoryChanges (ADR-0761)", () => {
  it("names every entry under the directory, itself included, changed since a time, never past a link", async () => {
    const before = Date.now() - 1000;
    const { denied } = await tree();
    const walked = await deniedDirectoryChanges(denied, before);
    expect(walked.complete).toBe(true);
    expect(walked.changes.map((change) => change.path).sort()).toEqual(
      [denied, `${denied}/app`, `${denied}/app/y.ts`, `${denied}/out`, `${denied}/x`].sort(),
    );
    for (const change of walked.changes) expect(Date.parse(change.at)).toBeGreaterThan(before);
    const times = walked.changes.map((change) => change.at);
    expect(times).toEqual([...times].sort());
    expect(await deniedDirectoryChanges(denied, Date.now() + 60_000)).toEqual({
      changes: [],
      complete: true,
    });
  });

  it("reads a directory that does not exist as unchanged, and one it cannot read as partial", async () => {
    const { root, denied } = await tree();
    expect(await deniedDirectoryChanges(resolve(root, "absent"), 0)).toEqual({
      changes: [],
      complete: true,
    });
    await mkdir(resolve(denied, "closed"));
    await chmod(resolve(denied, "closed"), 0o000);
    expect((await deniedDirectoryChanges(denied, 0)).complete).toBe(false);
  });

  it("stops partial at its bounds, never as a walk with nothing more in it", async () => {
    const { denied } = await tree();
    expect((await deniedDirectoryChanges(denied, 0, { entries: 2, changes: 100 })).complete).toBe(
      false,
    );
    const capped = await deniedDirectoryChanges(denied, 0, { entries: 100, changes: 2 });
    expect(capped).toMatchObject({ complete: false });
    expect(capped.changes).toHaveLength(2);
    expect((await deniedDirectoryChanges(denied, 0, { entries: 4, changes: 5 })).complete).toBe(
      true,
    );
  });
});
