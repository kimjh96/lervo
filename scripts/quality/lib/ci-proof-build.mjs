// What makes the built files of the workspace, beside their sources (ADR-1211). A ledger names the
// sources of a built file, but not the scripts and compilers that made it. When one of those changed,
// the file may have other bytes although no source did.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";

import { LOCKFILE } from "./ci-proof-trees.mjs";

/** A package of the workspace. */
const PACKAGE = /^(?:apps|packages)\/[^/]+/u;
/** The importer of the lockfile that the packages of the repository's own scripts belong to. */
const ROOT_IMPORTER = ".";
const BUILD_SCRIPTS = ["prebuild", "build", "postbuild"];
const DEPENDENCIES = ["dependencies", "devDependencies", "optionalDependencies"];
/** What code imports, requires, or resolves by name. */
const SPECIFIER = /(?:\bfrom|\bimport|\brequire(?:\.resolve)?)\s*\(?\s*["']([^"'\n]+)["']/gu;
/** Every path beside the file that it names, also one it only reads or starts. */
const RELATIVE = /["'](\.{1,2}\/[^"'\n]+)["']/gu;
const INSTALLED = /^(?<importer>.*?)\/?node_modules\/(?<name>(?:@[^/]+\/)?[^/]+)/u;
const PACKAGE_NAME = /^(?:@[^/]+\/)?[^/]+/u;
const NODE_MODULE = "node:";
const MAXIMUM_OUTPUT_BYTES = 64 * 1024 * 1024;

const buildScripts = (text) => {
  const { scripts = {} } = text === null ? {} : JSON.parse(text);
  return BUILD_SCRIPTS.map((name) => scripts[name] ?? "");
};
/** The directory of the package that `path` belongs to, or `null` outside every package. */
export const packageOf = (path) => PACKAGE.exec(path)?.[0] ?? null;
const importerOf = (path) => packageOf(path) ?? ROOT_IMPORTER;
/** Whether `path` is the manifest of the repository or of one of its packages. */
const isManifest = (path) => path === posix.join(importerOf(path), "package.json");

/** The tracked file that `specifier` names from `directory`; TypeScript is imported by its output's name. */
function fileAt(directory, specifier, tracked) {
  const path = posix.normalize(posix.join(directory, specifier));
  return [path, path.replace(/\.([cm]?)js$/u, ".$1ts")].find((each) => tracked.has(each)) ?? null;
}

/**
 * What every `build` script of the workspace at `root` runs: `files`, each script with all that it
 * imports or names, and `packages`, pairs of a lockfile importer and a package it takes from there.
 */
export function workspaceBuilders(root) {
  const listed = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: MAXIMUM_OUTPUT_BYTES,
  });
  const tracked = new Set(listed.split("\0").filter(Boolean));
  const read = (path) => readFileSync(join(root, path), "utf8");
  const files = new Set();
  const packages = new Map();
  const addPackage = (importer, name) => packages.set(`${importer} ${name}`, { importer, name });

  function addFile(path) {
    if (path === null || files.has(path)) return;
    files.add(path);
    const text = read(path);
    const directory = posix.dirname(path);
    for (const [, specifier] of text.matchAll(RELATIVE)) {
      const installed = INSTALLED.exec(posix.normalize(posix.join(directory, specifier)))?.groups;
      if (installed) addPackage(installed.importer || ROOT_IMPORTER, installed.name);
      else addFile(fileAt(directory, specifier, tracked));
    }
    for (const [, specifier] of text.matchAll(SPECIFIER))
      if (!specifier.startsWith(".") && !specifier.startsWith(NODE_MODULE))
        addPackage(importerOf(path), PACKAGE_NAME.exec(specifier)[0]);
  }

  for (const manifest of [...tracked].filter(isManifest)) {
    const text = read(manifest);
    const importer = importerOf(manifest);
    const fields = JSON.parse(text);
    const installed = new Set(DEPENDENCIES.flatMap((field) => Object.keys(fields[field] ?? {})));
    for (const word of buildScripts(text).join(" ").split(/\s+/u)) {
      if (installed.has(word)) addPackage(importer, word);
      addFile(fileAt(posix.dirname(manifest), word, tracked));
    }
  }
  return { files, packages: [...packages.values()] };
}

/** The first change between the trees of `compareTrees` to what makes built files, or `null`. */
export function buildChange(trees, builders) {
  const script = trees.changed.find(
    (path) =>
      builders.files.has(path) ||
      (isManifest(path) &&
        buildScripts(trees.textBefore(path)).join("\n") !==
          buildScripts(trees.textAfter(path)).join("\n")),
  );
  if (script !== undefined) return script;
  if (!trees.isChanged(LOCKFILE)) return null;
  const tool = builders.packages.find(({ importer, name }) =>
    trees.resolutionChanged(importer, name),
  );
  return tool?.name ?? null;
}
