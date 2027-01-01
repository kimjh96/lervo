import { utimesSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { UNVOUCHED_STAMP } from "../src/file-stamp.js";
import { QueryReadRecorder, queryReadsHold } from "../src/query-read-observation.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A clock past the racy window of every file a test has just written. */
const settled = () => Date.now() + 60_000;

async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-query-reads-"));
  roots.push(root);
  await mkdir(resolve(root, ".lervo/knowledge/claims"), { recursive: true });
  await writeFile(resolve(root, ".lervo/knowledge/claims/claim.json"), "{}\n");
  await mkdir(resolve(root, "published/notes"), { recursive: true });
  await writeFile(resolve(root, "published/notes/note.md"), "# Note\n");
  return root;
}

async function recorded(root: string, now: () => number) {
  const recorder = new QueryReadRecorder(root, now);
  await recorder.storedKnowledge();
  await recorder.publications(["published/notes/note.md"], {
    directories: new Set([root]),
    files: new Set(),
  });
  return recorder.finish();
}

it("judges stored knowledge and publications racy by the clock it is given", async () => {
  const root = await repository();

  const recent = await recorded(root, Date.now);
  const later = await recorded(root, settled);

  expect(recent.files.map(([, stamp]) => stamp)).toEqual([UNVOUCHED_STAMP, UNVOUCHED_STAMP]);
  expect(await queryReadsHold(recent)).toBe(false);
  expect(later.files.map(([, stamp]) => stamp)).not.toContain(UNVOUCHED_STAMP);
  expect(later.files.map(([absolute]) => absolute)).toEqual([
    resolve(root, ".lervo/knowledge/claims/claim.json"),
    resolve(root, "published/notes/note.md"),
  ]);
  expect(later.directories.map(([absolute]) => absolute)).toEqual([
    resolve(root, ".lervo/knowledge"),
    resolve(root, ".lervo/knowledge/claims"),
    resolve(root, ".lervo/state/knowledge/current/structural"),
    resolve(root, "published"),
    resolve(root, "published/notes"),
  ]);
  expect(await queryReadsHold(later)).toBe(true);
});

it("finds a stored file written after the record changed", async () => {
  const root = await repository();
  const before = await recorded(root, settled);

  await writeFile(resolve(root, ".lervo/knowledge/claims/claim.json"), '{"changed":true}\n');

  expect(await queryReadsHold(before)).toBe(false);
});

/**
 * Makes `relative` a symbolic link to itself. Listing it fails with ELOOP whoever runs the test, so
 * it stands for any entry that exists but cannot be observed.
 */
async function unobservable(root: string, relative: string): Promise<string> {
  const absolute = resolve(root, relative);
  await mkdir(dirname(absolute), { recursive: true });
  await symlink(basename(absolute), absolute);
  return absolute;
}

it("makes the whole record inexact when one stored-knowledge entry cannot be observed", async () => {
  const root = await repository();
  await unobservable(root, ".lervo/state/knowledge/current/structural");

  const record = await recorded(root, settled);

  expect(record.complete).toBe(false);
  // The other entries are still recorded; only the judgment that the record may be reused changes.
  expect(record.files.map(([absolute]) => absolute)).toContain(
    resolve(root, ".lervo/knowledge/claims/claim.json"),
  );
});

it("records every other entry before it returns when one fails at once", async () => {
  const root = await repository();
  await unobservable(root, ".lervo/state/knowledge/current/structural");
  // Listed one level after another, this file is reached long after the link above has failed.
  const deep = resolve(root, ".lervo/knowledge/claims", ...Array<string>(40).fill("deep"));
  await mkdir(deep, { recursive: true });
  await writeFile(resolve(deep, "claim.json"), "{}\n");

  const recorder = new QueryReadRecorder(root, settled);
  await recorder.storedKnowledge();

  const record = recorder.finish();
  expect(record.complete).toBe(false);
  expect(record.files.map(([absolute]) => absolute)).toContain(resolve(deep, "claim.json"));
});

it("judges a record that cannot be observed again as not holding", async () => {
  const root = await repository();
  const loop = await unobservable(root, "loop");

  // Recorded as absent, the loop's path now exists but cannot be listed: the check cannot tell
  // whether the query would read the same bytes, so it does not reuse what was prepared.
  expect(await queryReadsHold({ directories: [[loop, "absent"]], files: [] })).toBe(false);
});

it("takes a stamp's time before its stat, so a write at that moment counts as recent", async () => {
  const root = await repository();
  const claim = resolve(root, ".lervo/knowledge/claims/claim.json");
  // Past the racy window of the fixture's own writes; a stat taken first sees none of them as recent.
  const moment = settled();
  let calls = 0;
  // The first reading of the clock is the claim's; the claim is written at that moment.
  const writingClock = () => {
    if (calls++ === 0) {
      writeFileSync(claim, '{"changed":true}\n');
      utimesSync(claim, moment / 1000, moment / 1000);
    }
    return moment;
  };

  const { files } = await recorded(root, writingClock);
  expect(new Map(files).get(claim)).toBe(UNVOUCHED_STAMP);
});
