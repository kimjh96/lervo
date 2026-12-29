import { execFile } from "node:child_process";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, expect, it } from "vitest";

import { gitIn } from "../lib/changed-lines.mjs";
import { copyCheckout } from "../lib/checkout-copy.mjs";

let place;
let root;
let copy;
const write = (path, text) => writeFile(join(root, path), text);
const read = (path) => readFile(join(copy, path), "utf8");

beforeEach(async () => {
  place = await mkdtemp(join(tmpdir(), "lervo-copy-"));
  [root, copy] = [join(place, "root"), join(place, "copy")];
  await promisify(execFile)("git", ["init", "-q", root]);
  await mkdir(join(root, "src"));
  await mkdir(join(root, "gone"));
  await write(".gitignore", "built/\n.env\n");
  await write("src/kept.ts", "kept\n");
  await write("src/edited.ts", "before\n");
  await write("src/removed.ts", "removed\n");
  await write("gone/file.ts", "below a folder\n");
  await symlink("src", join(root, "link"));
  const git = gitIn(root);
  await git("add", "-A");
  await git("-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-qm", "start");
});
afterEach(() => rm(place, { recursive: true, force: true }));

it("holds the checkout as it stands, and Git says of it what it says of the checkout", async () => {
  await write("src/edited.ts", "after\n");
  await rm(join(root, "src/removed.ts"));
  await rm(join(root, "gone"), { recursive: true });
  await write("gone", "a file now\n");
  await write("src/staged.ts", "staged\n");
  await gitIn(root)("add", "src/staged.ts");
  await write("src/new.ts", "new\n");

  await copyCheckout(root, copy);

  const status = (git) => git("status", "--porcelain=v1");
  expect(await status(gitIn(copy))).toBe(await status(gitIn(root)));
  expect(await gitIn(copy)("rev-parse", "HEAD")).toBe(await gitIn(root)("rev-parse", "HEAD"));
  expect(await read("src/kept.ts")).toBe("kept\n");
  expect(await read("src/edited.ts")).toBe("after\n");
  expect(await read("src/staged.ts")).toBe("staged\n");
  expect(await read("src/new.ts")).toBe("new\n");
  expect(await read("gone")).toBe("a file now\n");
  expect(await readlink(join(copy, "link"))).toBe("src");
  await expect(read("src/removed.ts")).rejects.toMatchObject({ code: "ENOENT" });
});

it("does not follow the checkout once it was made", async () => {
  await copyCheckout(root, copy);
  await write("src/kept.ts", "edited later\n");
  expect(await read("src/kept.ts")).toBe("kept\n");
});

it("links what Git ignores, wherever it is, and Git ignores it there too", async () => {
  const folders = ["only/built", "src/[a] *built"];
  for (const folder of folders) await mkdir(join(root, folder), { recursive: true });
  await write(".git/info/exclude", "*built/\n");
  for (const folder of folders) await write(`${folder}/x.js`, "built\n");
  await write(".env", "local\n");

  await copyCheckout(root, copy);

  for (const path of ["only", "src/[a] *built", ".env"]) {
    expect((await lstat(join(copy, path))).isSymbolicLink()).toBe(true);
    expect(await readlink(join(copy, path))).toBe(join(root, path));
  }
  for (const folder of folders) expect(await read(`${folder}/x.js`)).toBe("built\n");
  // Nothing was linked through a link, which would have written in the checkout.
  expect(await readdir(join(root, "only/built"))).toEqual(["x.js"]);
  expect(await gitIn(copy)("status", "--porcelain=v1")).toBe("");
});

it("links an ignored file whose name begins with another's, or whose folder lost its files", async () => {
  await write(".git/info/exclude", ".env.local\n");
  await write(".env", "one\n");
  await write(".env.local", "two\n");
  await mkdir(join(root, "deep/er"), { recursive: true });
  await write("deep/er/kept.ts", "kept\n");
  await gitIn(root)("add", "-A");
  await rm(join(root, "deep/er/kept.ts"));
  await write("deep/er/.env", "three\n");

  await copyCheckout(root, copy);

  expect(await Promise.all([".env", ".env.local", "deep/er/.env"].map(read))).toEqual([
    ...["one\n", "two\n", "three\n"],
  ]);
});

it("copies a repository that stands in the checkout and is not its own", async () => {
  await promisify(execFile)("git", ["init", "-q", join(root, "other")]);
  await write("other/a.ts", "other\n");
  await copyCheckout(root, copy);
  expect(await read("other/a.ts")).toBe("other\n");
});

it("hides no failure to read the checkout", async () => {
  await expect(copyCheckout(join(place, "nowhere"), copy)).rejects.toThrow("nowhere");
  await chmod(join(root, "src/kept.ts"), 0o000);
  await expect(copyCheckout(root, copy)).rejects.toMatchObject({ code: "EACCES" });
});
