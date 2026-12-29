import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  forgetWrittenCheckout,
  noteWrittenCheckout,
  writtenCheckoutsOf,
} from "../src/owner-rule-written-sessions.js";

const session = { provider: "claude" as const, providerSessionId: "session-1" };
const wait = { waitMs: 1_000 };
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
    await forgetWrittenCheckout(root, session, "/a", wait);
    expect(await writtenCheckoutsOf(root, session)).toEqual(["/b"]);
    await forgetWrittenCheckout(root, session, "/b", wait);
    expect(await readdir(directory())).toEqual([]);
  });

  it("keeps the sixteen noted last", async () => {
    for (let index = 0; index < 18; index += 1) await note(`/${index}`);
    const kept = await writtenCheckoutsOf(root, session);
    expect([kept.length, kept[0], kept.at(-1)]).toEqual([16, "/2", "/17"]);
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
