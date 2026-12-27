import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";

import {
  governingPreference,
  repositoryPathsNamedIn,
  targetGovernance,
} from "../src/governing-preference.js";
import { writeGoverningIndex } from "../src/turn-governance.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function root() {
  const path = await mkdtemp(resolve(tmpdir(), "lervo-governing-preference-"));
  roots.push(path);
  await mkdir(resolve(path, "apps/cli/src"), { recursive: true });
  await mkdir(resolve(path, ".lervo/state"), { recursive: true });
  await writeFile(resolve(path, "apps/cli/src/query.ts"), "");
  await writeFile(resolve(path, "package.json"), "{}");
  await mkdir(resolve(path, "scripts"), { recursive: true });
  await writeFile(resolve(path, ".gitignore"), "");
  return path;
}

it("finds only existing repository paths written in a query sentence", async () => {
  const path = await root();
  expect(
    repositoryPathsNamedIn(
      path,
      "Fix ranking in apps/cli/src/query.ts, apps/cli/ and package.json; also scripts/ and .gitignore, not docs/missing.md, ../etc/passwd, or the scripts word alone.",
    ),
  ).toEqual(["apps/cli/src/query.ts", "apps/cli", "package.json", "scripts", ".gitignore"]);
});

it("reads the canon of the target paths from the stored governing index", async () => {
  const path = await root();
  expect(await governingPreference(path, ["apps/cli/src/query.ts"])).toEqual({
    named: [],
    nearby: [],
  });
  // Without an index a named document still governs itself.
  expect(await governingPreference(path, ["docs/a.md"])).toEqual({
    named: [{ path: "docs/a.md", weight: 1 }],
    nearby: [],
  });
  await writeGoverningIndex(path, {
    documents: ["docs/a.md", "docs/b.md"],
    entries: { "apps/cli/src/query.ts": [0, 1], "package.json": [0] },
    truncated: [],
  });
  expect(await governingPreference(path, ["apps/cli/src/query.ts", "package.json"])).toEqual({
    named: [
      { path: "docs/a.md", weight: 2 },
      { path: "docs/b.md", weight: 1 },
    ],
    nearby: [],
  });
});

it("names the documents of each target file itself, never of a directory, a document, or a missing file", async () => {
  const path = await root();
  const targets = ["apps/cli/src/query.ts", "package.json", "scripts", "docs/a.md", "gone.ts"];
  await mkdir(resolve(path, "docs"), { recursive: true });
  await writeFile(resolve(path, "docs/a.md"), "");
  expect((await targetGovernance(path, targets)).naming).toEqual({
    status: "unknown",
    files: ["apps/cli/src/query.ts", "package.json"],
  });
  expect((await targetGovernance(path, ["scripts"])).naming).toEqual({
    status: "read",
    named: [],
    unnamed: [],
    leftOut: [],
  });
  await writeGoverningIndex(path, {
    documents: ["docs/a.md", "docs/b.md"],
    entries: { "apps/cli/src/query.ts": [1], scripts: [0], "gone.ts": [0] },
    truncated: [],
  });
  expect((await targetGovernance(path, targets)).naming).toMatchObject({
    named: [{ path: "apps/cli/src/query.ts", documents: ["docs/b.md"] }],
    unnamed: ["package.json"],
  });
  await writeGoverningIndex(path, {
    documents: ["docs/a.md"],
    entries: { "apps/": [0] },
    truncated: [],
  });
  expect(await targetGovernance(path, ["apps/cli/src/query.ts"])).toEqual({
    canon: await governingPreference(path, ["apps/cli/src/query.ts"]),
    naming: { status: "read", named: [], unnamed: ["apps/cli/src/query.ts"], leftOut: [] },
  });
});

it("names what names a target file without governing it, for a named file and an unnamed one", async () => {
  const path = await root();
  await writeGoverningIndex(path, {
    documents: ["docs/a.md"],
    entries: { "apps/cli/src/query.ts": [0] },
    truncated: [],
    leftOut: {
      documents: ["docs/evidence/x.md", "docs/roadmap/y.md"],
      entries: {
        "apps/cli/src/query.ts": { record: { count: 3, documents: [0] } },
        "package.json": { roadmap: { count: 1, documents: [1] } },
        scripts: { record: { count: 1, documents: [0] } },
      },
    },
  });
  const targets = ["apps/cli/src/query.ts", "package.json", "scripts"];
  expect((await targetGovernance(path, targets)).naming).toEqual({
    status: "read",
    named: [{ path: "apps/cli/src/query.ts", documents: ["docs/a.md"] }],
    unnamed: ["package.json"],
    leftOut: [
      {
        path: "apps/cli/src/query.ts",
        groups: [{ reason: "record", count: 3, documents: ["docs/evidence/x.md"] }],
      },
      {
        path: "package.json",
        groups: [{ reason: "roadmap", count: 1, documents: ["docs/roadmap/y.md"] }],
      },
    ],
  });
});
