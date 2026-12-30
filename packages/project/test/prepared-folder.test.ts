import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, resolve } from "node:path";

import { beforeEach, expect, it } from "vitest";

import { copyPrepared } from "./prepared-folder.fixture.js";

let directory = "";
let name = "";
beforeEach(async () => {
  directory = await mkdtemp(resolve(tmpdir(), "lervo-prepared-folder-"));
  // What is prepared stays for the whole run, so each test names its own.
  name = basename(directory);
});

const to = (copy: string) => resolve(directory, copy, "checkout");
const writes = (content: string) => (prepared: string) =>
  writeFile(resolve(prepared, "file"), content);
const read = (copy: string) => readFile(resolve(to(copy), "file"), "utf8");

it("prepares once, and gives every test a folder of its own", async () => {
  await copyPrepared(name, to("one"), writes("prepared"));
  await writeFile(resolve(to("one"), "file"), "changed by a test");
  await copyPrepared(name, to("two"), () => Promise.reject(new Error("It was prepared before.")));
  expect(await read("two")).toBe("prepared");
  expect(await read("one")).toBe("changed by a test");
});

it("gives all of them one result when workers prepare at the same time", async () => {
  const copies = ["one", "two", "three"];
  await Promise.all(copies.map((copy) => copyPrepared(name, to(copy), writes(copy))));
  const [first, ...rest] = await Promise.all(copies.map(read));
  expect(copies).toContain(first);
  expect(rest).toEqual([first, first]);
});

it("keeps nothing of a preparation that failed, so the next test prepares again", async () => {
  const failure = new Error("Git could not commit.");
  await expect(copyPrepared(name, to("one"), () => Promise.reject(failure))).rejects.toBe(failure);
  await copyPrepared(name, to("two"), writes("prepared"));
  expect(await read("two")).toBe("prepared");
  const kept = await readdir(resolve(tmpdir(), "lervo-prepared"));
  expect(kept.filter((entry) => entry.includes(name))).toEqual([name]);
});

it("refuses to fill a folder that already holds one of the files", async () => {
  await copyPrepared(name, to("one"), writes("prepared"));
  await expect(copyPrepared(name, to("one"), writes("prepared"))).rejects.toMatchObject({
    code: "ERR_FS_CP_EEXIST",
  });
});
