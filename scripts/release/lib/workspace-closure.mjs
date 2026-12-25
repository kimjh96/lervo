import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";

/** Every workspace package under apps/ and packages/, by package name. */
export async function workspaceCatalog(repositoryRoot) {
  const result = new Map();
  for (const parent of ["apps", "packages"]) {
    for (const entry of await readdir(resolve(repositoryRoot, parent), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const directory = `${parent}/${entry.name}`;
      try {
        const manifest = JSON.parse(
          await readFile(resolve(repositoryRoot, directory, "package.json"), "utf8"),
        );
        if (typeof manifest.name === "string") result.set(manifest.name, { directory, manifest });
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
    }
  }
  return result;
}

/** The directories of the seed packages and every workspace package they depend on at run time. */
export function workspaceClosure(catalog, seeds) {
  const selected = new Set();
  const pending = [...seeds];
  while (pending.length > 0) {
    const name = pending.pop();
    if (selected.has(name)) continue;
    const entry = catalog.get(name);
    if (entry === undefined) continue;
    selected.add(name);
    for (const dependencyName of Object.keys(entry.manifest.dependencies ?? {})) {
      if (catalog.has(dependencyName)) pending.push(dependencyName);
    }
  }
  return [...selected].map((name) => catalog.get(name).directory);
}
