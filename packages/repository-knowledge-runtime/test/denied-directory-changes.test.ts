import { chmod, mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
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

  it("orders changes by their time before their path, and by path only where times tie", async () => {
    const { denied } = await tree();
    // Setting a time changes the status time to now, so the content times are set ahead of now:
    // each entry's change time is then the one set, and the walk from `since` keeps only these.
    const since = Date.now() + 60_000;
    const order = async (early: string, late: string) => {
      await utimes(resolve(denied, early), new Date(since), new Date(since + 1000));
      await utimes(resolve(denied, late), new Date(since), new Date(since + 2000));
      return (await deniedDirectoryChanges(denied, since)).changes.map((change) => change.path);
    };
    expect(await order("app/y.ts", "x")).toEqual([`${denied}/app/y.ts`, `${denied}/x`]);
    // x sorts after app/y.ts by path, yet it changed first, so it comes first.
    expect(await order("x", "app/y.ts")).toEqual([`${denied}/x`, `${denied}/app/y.ts`]);
    // With the times tied, the path decides, whatever order the walk met them in.
    await utimes(resolve(denied, "x"), new Date(since), new Date(since + 3000));
    await utimes(resolve(denied, "app/y.ts"), new Date(since), new Date(since + 3000));
    expect(
      (await deniedDirectoryChanges(denied, since)).changes.map((change) => change.path),
    ).toEqual([`${denied}/app/y.ts`, `${denied}/x`]);
  });

  it("counts an entry whose content time was set back, by its status time", async () => {
    const since = Date.now() - 1000;
    const { denied } = await tree();
    const old = new Date("2001-01-01T00:00:00.000Z");
    await utimes(resolve(denied, "app/y.ts"), old, old);
    const { changes } = await deniedDirectoryChanges(denied, since);
    const setBack = changes.find((change) => change.path === `${denied}/app/y.ts`);
    expect(Date.parse(setBack?.at ?? "")).toBeGreaterThanOrEqual(since);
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
