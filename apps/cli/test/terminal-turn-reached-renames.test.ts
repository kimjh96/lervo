// A prompt renames its session's notes while another session's check looks for who reached a
// checkout first. Each test puts the rename at one moment of that look.
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { firstReachedAt } from "../src/terminal-turn-reached-checkouts.js";

/** What happens just after the `nth` listing of a folder, and what a listing leaves out. */
const listing: { count: number; left: (nth: number) => string[]; after: () => Promise<void> } = {
  count: 0,
  left: () => [],
  after: async () => undefined,
};
/** What happens just before a file is opened. */
const opening: { before: (name: string) => Promise<void> } = { before: async () => undefined };
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readdir: async (path: string) => {
      const names = await actual.readdir(path);
      listing.count += 1;
      const left = listing.left(listing.count);
      await listing.after();
      return names.filter((name) => !left.includes(name));
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      await opening.before(basename(String(args[0])));
      return actual.open(...args);
    },
  };
});

const SESSION = `ses_${"a".repeat(64)}`;
const RUNNING = `${SESSION}.jsonl`;
const ENDED = `${SESSION}.ended.jsonl`;
const AT = "2026-01-01T00:00:01.000Z";

const bases: string[] = [];
afterEach(async () => {
  listing.count = 0;
  listing.left = () => [];
  listing.after = async () => undefined;
  opening.before = async () => undefined;
  await Promise.all(bases.splice(0).map((base) => rm(base, { recursive: true, force: true })));
});

/** A repository whose one session noted `checkout` in its running turn. */
async function noted() {
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-reached-renames-")));
  bases.push(root);
  const notes = resolve(root, ".lervo/state/terminal-integration/turn-reached");
  await mkdir(notes, { recursive: true, mode: 0o700 });
  const checkout = resolve(root, "side");
  await mkdir(checkout);
  await writeFile(resolve(notes, RUNNING), `${JSON.stringify({ at: AT, checkout })}\n`);
  let renamed = false;
  const prompt = async () => {
    if (renamed) return;
    renamed = true;
    await rename(resolve(notes, RUNNING), resolve(notes, ENDED));
  };
  return { root, checkout, prompt };
}

it("finds notes a prompt renames after they were listed", async () => {
  const { root, checkout, prompt } = await noted();
  listing.after = prompt;
  expect(await firstReachedAt(root, checkout)).toEqual(new Date(AT));
});

it.each([RUNNING, ENDED])("finds notes a prompt renames just before %s is opened", async (name) => {
  const { root, checkout, prompt } = await noted();
  opening.before = async (opened) => {
    if (opened === name) await prompt();
  };
  expect(await firstReachedAt(root, checkout)).toEqual(new Date(AT));
});

it("finds notes that one listing leaves out under both names", async () => {
  const { root, checkout } = await noted();
  listing.left = (nth) => (nth === 1 ? [RUNNING, ENDED] : []);
  expect(await firstReachedAt(root, checkout)).toEqual(new Date(AT));
});
