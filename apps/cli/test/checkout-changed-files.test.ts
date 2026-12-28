import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { lookAtCheckout } from "../src/checkout-changed-files.js";

const execute = promisify(execFile);
let root = "";
const git = (...args: string[]) =>
  execute("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args]);
/** Git as it ran an hour ago, so its commits are older than any time a test looks from. */
const old = (...args: string[]) =>
  execute("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args], {
    env: { ...process.env, GIT_COMMITTER_DATE: new Date(Date.now() - 3_600_000).toISOString() },
  });
/**
 * A time after everything done so far, returned once a file written now is stamped at or after it.
 * Git dates a commit by its whole second. Linux stamps a file with its last clock tick, a few
 * milliseconds back, so a write right after the time was read would count as one before it.
 */
const later = async () => {
  await new Promise((done) => setTimeout(done, 1_000 - (Date.now() % 1_000) + 20));
  const since = new Date();
  const probe = resolve(root, ".git/clock-probe");
  do await writeFile(probe, "");
  while ((await stat(probe)).mtimeMs < since.getTime());
  return since;
};
const changedNow = async () => (await lookAtCheckout(root, null)).changed;
const writtenFiles = async (since: Date) => (await lookAtCheckout(root, since)).written;
/** The paths alone, each once. */
const writtenSince = async (since: Date) => {
  const files = await writtenFiles(since);
  return files === null ? null : [...new Set(files.map(({ path }) => path))];
};
const put = (name: string, text: string) => writeFile(resolve(root, name), text);

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-changed-files-"));
  await git("init", "-q", "-b", "main");
  await put(".gitignore", "ignored.txt\n");
  await put("a.ts", "a\n");
  await put("gone.ts", "gone\n");
  await git("add", ".");
  await git("commit", "-q", "-m", "first");
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("the files a checkout shows as changed (ADR-0886)", () => {
  it("names changed, new, and deleted files, and never an ignored one", async () => {
    expect(await changedNow()).toEqual([]);
    await put("a.ts", "b\n");
    await put("new file.ts", "n\n");
    await put("ignored.txt", "i\n");
    await rm(resolve(root, "gone.ts"));
    expect((await changedNow())?.sort()).toEqual(["a.ts", "gone.ts", "new file.ts"]);
  });

  it("is null, never empty, when Git cannot say", async () => {
    await rm(resolve(root, ".git"), { recursive: true });
    expect(await changedNow()).toBeNull();
  });

  it("leaves out what a waiting merge brought as the merged branch has it", async () => {
    await git("checkout", "-q", "-b", "side");
    await put("side.ts", "side\n");
    await put("both.ts", "side\n");
    await git("add", ".");
    await git("commit", "-q", "-m", "side");
    await git("checkout", "-q", "main");
    await put("a.ts", "main\n");
    await git("commit", "-q", "-a", "-m", "main");
    await git("merge", "-q", "--no-commit", "--no-ff", "side");
    await put("both.ts", "edited here\n");
    await put("mine.ts", "mine\n");
    expect((await changedNow())?.sort()).toEqual(["both.ts", "mine.ts"]);
  });

  it("keeps the files written since a time, one that kept an older write time too", async () => {
    await put("old.ts", "o\n");
    const since = await later();
    await put("fresh.ts", "f\n");
    await put("unpacked.ts", "u\n");
    await utimes(resolve(root, "unpacked.ts"), new Date(1_000), new Date(1_000));
    expect(await writtenSince(since)).toEqual(["fresh.ts", "unpacked.ts"]);
  });

  it("names the files committed since, deleted ones and those of a branch left again too", async () => {
    const since = await later();
    await git("checkout", "-q", "-b", "side");
    await put("new é.ts", "n\n");
    await rm(resolve(root, "gone.ts"));
    await git("add", ".");
    await git("commit", "-q", "-m", "second");
    await git("checkout", "-q", "main");
    expect(await changedNow()).toEqual([]);
    expect((await writtenSince(since))?.sort()).toEqual(["gone.ts", "new é.ts"]);
    expect(await writtenSince(new Date(Date.now() + 5_000))).toEqual([]);
  });

  it("times a committed file by its write, and one changed again by both (ADR-0908)", async () => {
    const since = await later();
    await put("a.ts", "committed\n");
    await put("again.ts", "first\n");
    const between = await later();
    await git("add", ".");
    await git("commit", "-q", "-m", "second");
    await rm(resolve(root, "gone.ts"));
    await git("commit", "-q", "-a", "-m", "third");
    const second = await later();
    await put("again.ts", "second\n");
    const files = (await writtenFiles(since))!;
    const times = (path: string) =>
      files
        .filter((file) => file.path === path)
        .map(({ at }) => at)
        .sort();
    // Written before `between`, though the commit came after it.
    expect(times("a.ts")).toHaveLength(1);
    expect(times("a.ts")[0]).toBeLessThanOrEqual(between.getTime());
    // A deleted file has no time of its own, so its commit's stands for it.
    expect(times("gone.ts")).toHaveLength(1);
    expect(times("gone.ts")[0]).toBeGreaterThanOrEqual(between.getTime());
    expect(times("again.ts")).toHaveLength(2);
    expect(times("again.ts")[0]).toBeLessThan(second.getTime());
    expect(times("again.ts")[1]).toBeGreaterThanOrEqual(second.getTime());
  });

  it("names a renamed file by both its names, before its commit and after", async () => {
    const since = await later();
    await git("mv", "a.ts", "moved.ts");
    expect((await changedNow())?.sort()).toEqual(["a.ts", "moved.ts"]);
    await git("commit", "-q", "-m", "move");
    expect((await writtenSince(since))?.sort()).toEqual(["a.ts", "moved.ts"]);
  });

  it("names both names of a file renamed while a merge waits", async () => {
    await git("checkout", "-q", "-b", "side");
    await put("side.ts", "side\n");
    await git("add", ".");
    await git("commit", "-q", "-m", "side");
    await git("checkout", "-q", "main");
    await git("merge", "-q", "--no-commit", "--no-ff", "side");
    await git("mv", "a.ts", "moved.ts");
    expect((await changedNow())?.sort()).toEqual(["a.ts", "moved.ts"]);
  });

  it("names the files of a commit without a parent when Git is set to leave them out", async () => {
    await git("config", "log.showRoot", "false");
    const since = await later();
    await git("checkout", "-q", "--orphan", "fresh");
    await put("a.ts", "b\n");
    await git("commit", "-q", "-a", "-m", "root");
    expect((await writtenSince(since))?.sort()).toEqual([".gitignore", "a.ts", "gone.ts"]);
  });

  it("leaves out older commits HEAD moved to, and names a merge's own files only", async () => {
    await git("checkout", "-q", "-b", "side");
    await put("a.ts", "side\n");
    await put("side.ts", "side\n");
    await git("add", ".");
    await old("commit", "-q", "-m", "side");
    await git("checkout", "-q", "main");
    await put("a.ts", "main\n");
    await old("commit", "-q", "-a", "-m", "main");
    const since = await later();
    await git("checkout", "-q", "side");
    await git("checkout", "-q", "main");
    expect(await writtenSince(since)).toEqual([]);
    await git("merge", "-q", "side").catch(() => undefined);
    await put("a.ts", "both\n");
    await git("commit", "-q", "-a", "-m", "merge");
    expect(await writtenSince(since)).toEqual(["a.ts"]);
  });

  it("names a commit behind many later moves of HEAD, and one before a log line it cannot read", async () => {
    const since = await later();
    await put("a.ts", "b\n");
    await git("commit", "-q", "-a", "-m", "second");
    const log = resolve(root, ".git/logs/HEAD");
    const lines = await readFile(log, "utf8");
    const last = lines.trimEnd().split("\n").at(-1)!;
    await writeFile(log, `${lines}${`${last}\n`.repeat(200)}`);
    expect(await writtenSince(since)).toEqual(["a.ts"]);
    // Moves older than `since` fill the end of the log, and one line there has no time.
    const older = lines.split("\n")[0]!.replace(/> \d+ /u, "> 1 ");
    await writeFile(log, `${lines}${`${older}\n`.repeat(200)}`);
    expect(await writtenSince(since)).toEqual([]);
    await writeFile(log, `${lines}${`${older}\n`.repeat(200)}${older.replace("> 1 ", "> ")}\n`);
    expect(await writtenSince(since)).toEqual(["a.ts"]);
    // The last line is still being written, so its move is not known yet.
    await writeFile(log, `${lines}${`${older}\n`.repeat(200)}${older.slice(0, 20)}`);
    expect(await writtenSince(since)).toEqual(["a.ts"]);
  });

  it("is null when the checkout keeps no log of its commits, and names uncommitted files before the first one", async () => {
    await rm(resolve(root, ".git/logs"), { recursive: true });
    expect(await writtenSince(new Date(0))).toBeNull();
    await rm(resolve(root, ".git"), { recursive: true });
    await git("init", "-q", "-b", "main");
    expect(await writtenSince(new Date(0))).toEqual([".gitignore", "a.ts", "gone.ts"]);
  });
});
