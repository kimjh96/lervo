import { chmod, mkdir, mkdtemp, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, resolve } from "node:path";

import { beforeEach, expect, it } from "vitest";

import { copyPrepared } from "../src/index.js";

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
});

it("tells a preparation that met an existing file from another worker's folder", async () => {
  const failure = Object.assign(new Error("The file exists."), { code: "EEXIST" });
  await expect(copyPrepared(name, to("one"), () => Promise.reject(failure))).rejects.toBe(failure);
});

it("refuses to fill a folder that already holds one of the files", async () => {
  await copyPrepared(name, to("one"), writes("prepared"));
  await expect(copyPrepared(name, to("one"), writes("prepared"))).rejects.toMatchObject({
    code: "ERR_FS_CP_EEXIST",
  });
});

it("gives the copy's folders the modes of the prepared ones", async () => {
  const modes = { ".": 0o700, private: 0o700, "private/shared": 0o775, open: 0o755 };
  await copyPrepared(name, to("one"), async (prepared) => {
    await mkdir(resolve(prepared, "private/shared"), { recursive: true });
    await mkdir(resolve(prepared, "open"));
    for (const [folder, mode] of Object.entries(modes))
      await chmod(resolve(prepared, folder), mode);
  });
  const copied = Object.keys(modes).map(async (folder) => [
    folder,
    (await stat(resolve(to("one"), folder))).mode & 0o777,
  ]);
  expect(Object.fromEntries(await Promise.all(copied))).toEqual(modes);
});

it("refuses content that names the folder it was made in, and keeps none of it", async () => {
  const named = copyPrepared(name, to("one"), async (prepared) => {
    await mkdir(resolve(prepared, "backup"));
    await writeFile(resolve(prepared, "backup/manifest.json"), JSON.stringify({ root: prepared }));
    await symlink(resolve(prepared, "backup"), resolve(prepared, "link"));
  });
  await expect(named).rejects.toThrow(/made in: backup\/manifest\.json, link$/);
  await copyPrepared(name, to("two"), writes("prepared"));
  expect(await read("two")).toBe("prepared");
});
