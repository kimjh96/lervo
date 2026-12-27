import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { compareCiTestTrees, readCiTestTree } from "../lib/ci-test-ledger-changes.mjs";

const store = "node_modules/.pnpm/zod@4.0.0/node_modules/zod";
let root;

const at = (path) => resolve(root, path);
function write(path, text = path) {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), text);
}

beforeEach(() => {
  root = mkdtempSync(resolve(tmpdir(), "lervo-ci-tree-"));
  for (const path of [".git/HEAD", "src/a.ts", "src/deep/b.ts", "docs/c.md", "core/index.ts"])
    write(path);
  write(`${store}/index.js`);
  symlinkSync(".pnpm/zod@4.0.0/node_modules/zod", at("node_modules/zod"));
  mkdirSync(at("app/node_modules/@lervo"), { recursive: true });
  symlinkSync("../../../core", at("app/node_modules/@lervo/core"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** What `act` changed, as a question about one closure. */
function changesOf(act) {
  const before = readCiTestTree(root);
  act();
  const changes = compareCiTestTrees(root, before, readCiTestTree(root));
  return {
    changed: changes.changed,
    path: (...paths) => changes.firstOf({ paths, dependencies: [] }),
    dependency: (...dependencies) => changes.firstOf({ paths: [], dependencies }),
  };
}

it("finds nothing after reads, and leaves .git to its own reason", () => {
  const changes = changesOf(() => {
    readFileSync(at("src/a.ts"));
    write(".git/HEAD", "other");
    write(".git/new");
  });
  expect(changes.changed).toEqual([]);
  expect(changes.path(".", "src/a.ts", "src/none.ts", "app/node_modules/@lervo/core")).toBeNull();
  expect(changes.dependency("package:zod", "pnpm:zod@4.0.0", "package:absent")).toBeNull();
});

it("finds a written file, every directory above it, and nothing beside it", () => {
  const changes = changesOf(() => write("src/deep/b.ts", "other"));
  expect(changes.changed).toEqual(["src/deep/b.ts"]);
  for (const path of ["src/deep/b.ts", "src/deep", "src", "."])
    expect(changes.path("docs", path)).toBe(path);
  expect(changes.path("docs", "docs/c.md", "src/a.ts", "src/deep/none.ts")).toBeNull();
});

it("finds a file that was written and restored with its content, mode and times", () => {
  // A whole second: utimes takes seconds as a double, which cannot hold every fraction.
  const second = 1_700_000_000;
  utimesSync(at("src/a.ts"), second, second);
  const { mtimeMs, mode } = statSync(at("src/a.ts"));
  const changes = changesOf(() => {
    write("src/a.ts", "other");
    write("src/a.ts");
    chmodSync(at("src/a.ts"), mode);
    utimesSync(at("src/a.ts"), second, second);
  });
  expect(statSync(at("src/a.ts")).mtimeMs).toBe(mtimeMs);
  expect(changes.path("src/a.ts")).toBe("src/a.ts");
});

it("finds a path that was there only for a while, by its nearest directory", () => {
  const changes = changesOf(() => {
    write("src/passing/x.ts");
    rmSync(at("src/passing"), { recursive: true });
  });
  expect(changes.path("src/passing/x.ts")).toBe("src/passing/x.ts");
  expect(changes.path("src")).toBe("src");
  expect(changes.path("src/a.ts", "docs/none.md")).toBeNull();
});

it("finds a removed path and one that another file replaced", () => {
  const changes = changesOf(() => {
    unlinkSync(at("docs/c.md"));
    write("spare");
    renameSync(at("spare"), at("src/a.ts"));
  });
  expect(changes.changed).toEqual([".", "docs", "docs/c.md", "src", "src/a.ts"]);
  expect(changes.path("docs/c.md")).toBe("docs/c.md");
  expect(changes.path("src/a.ts")).toBe("src/a.ts");
});

/** Puts another directory in the place of `path` for a while, then puts the first one back. */
function replaceForAWhile(path, file) {
  renameSync(at(path), at("held"));
  write(`${path}/${file}`, "other");
  rmSync(at(path), { recursive: true });
  renameSync(at("held"), at(path));
}

it("finds a file whose parent or grandparent was replaced for a while", () => {
  write("src/deep/er/d.ts");
  for (const [path, file] of [
    ["src/deep", "b.ts"],
    ["src", "deep/b.ts"],
  ]) {
    const changes = changesOf(() => replaceForAWhile(path, file));
    expect(changes.changed).not.toContain("src/deep/b.ts");
    for (const read of ["src/deep/b.ts", "src/deep/er/d.ts", "src/deep/none/x.ts"])
      expect(changes.path("docs/c.md", read)).toBe(read);
  }
});

it("keeps the files beside one that was added to their directory", () => {
  const changes = changesOf(() => write("src/deep/new.ts"));
  expect(changes.changed).toEqual(["src/deep", "src/deep/new.ts"]);
  expect(changes.path("src/deep/b.ts", "src/a.ts")).toBeNull();
});

it("finds a replaced directory on the way through a link", () => {
  write("packages/core/index.ts");
  write("holder/keep");
  symlinkSync("../packages/core", at("holder/direct"));
  symlinkSync("holder/direct", at("chained"));
  symlinkSync(realpathSync(at("packages/core")), at("docs/absolute"));
  const reads = ["holder/direct/index.ts", "chained/index.ts", "docs/absolute/index.ts"];
  const leading = changesOf(() => replaceForAWhile("packages", "core/index.ts"));
  for (const read of reads) expect(leading.path("docs/c.md", read)).toBe(read);
  // The directory that holds the second link of a chain is on the way too.
  const between = changesOf(() => replaceForAWhile("holder", "direct/index.ts"));
  for (const read of reads.slice(0, 2))
    expect(between.path("docs/absolute/index.ts", read)).toBe(read);
  expect(changesOf(() => {}).path(...reads)).toBeNull();
});

it("follows a workspace link to the files it leads to", () => {
  const changes = changesOf(() => write("core/index.ts", "other"));
  const linked = "app/node_modules/@lervo/core";
  expect(changes.path(`${linked}/index.ts`)).toBe(`${linked}/index.ts`);
  expect(changes.path(linked)).toBe(linked);
  expect(changes.path("app")).toBeNull();
});

it("treats a link that leads nowhere the trees show as changed", () => {
  symlinkSync(tmpdir(), at("outside"));
  symlinkSync("missing", at("dangling"));
  const changes = changesOf(() => {});
  expect(changes.path("outside/x")).toBe("outside/x");
  expect(changes.path("dangling")).toBe("dangling");
});

it("finds a changed package by its store entry and by the name a link gives it", () => {
  const changes = changesOf(() => write(`${store}/index.js`, "other"));
  expect(changes.dependency("pnpm:zod@4.0.0")).toBe("pnpm:zod@4.0.0");
  expect(changes.dependency("package:zod")).toBe("package:zod");
  expect(changes.dependency("pnpm:ajv@8.0.0", "package:ajv")).toBeNull();
});

it("trusts only a store entry that is there once a package came or went", () => {
  const changes = changesOf(() => {
    write("node_modules/passing/index.js");
    rmSync(at("node_modules/passing"), { recursive: true });
  });
  for (const key of ["package:passing", "package:zod", "pnpm:passing@1.0.0"])
    expect(changes.dependency("pnpm:zod@4.0.0", key)).toBe(key);
});

it("trusts no package whose container was replaced for a while", () => {
  const store = changesOf(() => replaceForAWhile("node_modules", ".pnpm/zod@4.0.0/index.js"));
  expect(store.dependency("pnpm:zod@4.0.0")).toBe("pnpm:zod@4.0.0");
  const nested = changesOf(() => replaceForAWhile("app", "node_modules/zod/index.js"));
  expect(nested.dependency("pnpm:zod@4.0.0", "package:zod")).toBe("package:zod");
});
