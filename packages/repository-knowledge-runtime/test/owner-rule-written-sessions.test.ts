import { mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  forgetWrittenCheckout,
  noteWrittenCheckout,
  writtenCheckoutsOf,
} from "../src/owner-rule-written-sessions.js";

const session = { provider: "claude" as const, providerSessionId: "session-1" };
const wait = { waitMs: 1_000 };
const done = { ...wait, nothingLeft: async () => true };
let root = "";
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-written-sessions-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));
const directory = () => resolve(root, ".lervo/state/knowledge/written-sessions");
const note = (checkout: string) => noteWrittenCheckout(root, session, checkout, wait);

describe("the checkouts a session has breaks to follow in (ADR-1123)", () => {
  it("keeps each once, for its own session, until it is forgotten", async () => {
    expect(await writtenCheckoutsOf(root, session)).toEqual([]);
    await note("/a");
    await note("/b");
    await note("/a");
    expect(await writtenCheckoutsOf(root, session)).toEqual(["/a", "/b"]);
    const other = { provider: "codex" as const, providerSessionId: "session-1" };
    expect(await writtenCheckoutsOf(root, other)).toEqual([]);
    await forgetWrittenCheckout(root, session, "/a", { ...wait, nothingLeft: async () => false });
    expect(await writtenCheckoutsOf(root, session)).toEqual(["/a", "/b"]);
    await forgetWrittenCheckout(root, session, "/a", done);
    expect(await writtenCheckoutsOf(root, session)).toEqual(["/b"]);
    await forgetWrittenCheckout(root, session, "/b", done);
    expect(await readdir(directory())).toEqual([]);
  });

  it("keeps the sixteen noted last", async () => {
    for (let index = 0; index < 18; index += 1) await note(`/${index}`);
    const kept = await writtenCheckoutsOf(root, session);
    expect([kept.length, kept[0], kept.at(-1)]).toEqual([16, "/2", "/17"]);
  });

  it("keeps the 256 sessions changed last, and removes none it cannot look at", async () => {
    await note("/a");
    const file = (index: number) =>
      resolve(directory(), `${index.toString(16).padStart(32, "0")}.json`);
    for (let index = 0; index < 256; index += 1) {
      await writeFile(file(index), "{}");
      await utimes(file(index), index + 1, index + 1);
    }
    await note("/b");
    const kept = await readdir(directory());
    expect(kept).toHaveLength(256);
    expect(kept).not.toContain(basename(file(0)));
    expect(await writtenCheckoutsOf(root, session)).toEqual(["/a", "/b"]);
    await symlink(resolve(root, "nowhere"), file(0));
    await expect(note("/c")).rejects.toThrow("ENOENT");
    expect(await readdir(directory())).toHaveLength(257);
  });

  it("keeps one noted again while another turn's end forgets it", async () => {
    await note("/a");
    let noted: Promise<void> | undefined;
    await forgetWrittenCheckout(root, session, "/a", {
      ...wait,
      nothingLeft: async () => {
        noted = note("/a");
        await setTimeout(50);
        return true;
      },
    });
    await noted;
    expect(await writtenCheckoutsOf(root, session)).toEqual(["/a"]);
  });

  it("loses none noted at once", async () => {
    await Promise.all(["/a", "/b", "/c", "/d"].map(note));
    expect((await writtenCheckoutsOf(root, session)).toSorted()).toEqual(["/a", "/b", "/c", "/d"]);
  });

  it("neither reads an unreadable list as empty nor writes over it", async () => {
    await note("/a");
    const [name] = await readdir(directory());
    const path = resolve(directory(), name!);
    await writeFile(path, "{");
    await expect(writtenCheckoutsOf(root, session)).rejects.toThrow("cannot be read");
    await expect(note("/b")).rejects.toThrow("cannot be read");
  });
});
