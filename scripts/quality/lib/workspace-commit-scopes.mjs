import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import { trackedPackages } from "./tracked-packages.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function packageScope(name) {
  if (typeof name !== "string" || !name.startsWith("@lervo/") || name.length === "@lervo/".length) {
    throw new Error("Every workspace package must have an @lervo/<scope> name.");
  }
  return name.slice("@lervo/".length);
}

function packageDirectories(root) {
  const workspacePath = resolve(root, "pnpm-workspace.yaml");
  const workspace = parse(readFileSync(workspacePath, "utf8"));
  if (!Array.isArray(workspace?.packages) || workspace.packages.length === 0) {
    throw new Error("pnpm-workspace.yaml has no package patterns.");
  }
  const parents = workspace.packages.map((pattern) => {
    const match = /^([^/*]+)\/\*$/u.exec(pattern);
    if (match === null)
      throw new Error(`Unsupported workspace package pattern: ${String(pattern)}`);
    return match[1];
  });
  // A folder a removed package left behind is not a package (`tracked-packages.mjs`).
  const tracked = trackedPackages(root, parents);
  return parents.flatMap((name) => {
    const parent = resolve(root, name);
    return readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .filter((entry) => tracked === null || tracked.has(`${name}/${entry.name}`))
      .map((entry) => resolve(parent, entry.name));
  });
}

export function workspaceCommitScopes(root = repositoryRoot) {
  const scopes = packageDirectories(resolve(root))
    .map((directory) => {
      const manifestPath = resolve(directory, "package.json");
      const metadata = lstatSync(manifestPath);
      if (!metadata.isFile() || metadata.isSymbolicLink()) {
        throw new Error(`Unsafe workspace package manifest: ${manifestPath}`);
      }
      return packageScope(JSON.parse(readFileSync(manifestPath, "utf8")).name);
    })
    .sort();
  if (new Set(scopes).size !== scopes.length)
    throw new Error("Workspace package names produce duplicate commit scopes.");
  return scopes;
}
