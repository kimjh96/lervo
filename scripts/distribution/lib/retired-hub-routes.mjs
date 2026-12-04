// ADR-0694 proof P5: the built CLI and Node carry none of the routes the retired Hub served.
import { readdir, readFile } from "node:fs/promises";
import { extname, relative, resolve } from "node:path";

export const RETIRED_HUB_ROUTES = Object.freeze([
  "v1/sync/projects",
  "v1/commands/projects",
  "v1/policy/projects",
  "v1/runtime-changes/projects",
]);

const SCRIPT_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);

async function scriptFiles(path) {
  const entries = await readdir(path, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const child = resolve(path, entry.name);
    if (entry.isDirectory()) files.push(...(await scriptFiles(child)));
    else if (entry.isFile() && SCRIPT_EXTENSIONS.has(extname(entry.name))) files.push(child);
  }
  return files;
}

/** Each built script file under `directory` that names a retired Hub route, with the route. */
export async function findRetiredHubRoutes(directory) {
  const found = [];
  for (const file of (await scriptFiles(directory)).sort()) {
    const content = await readFile(file, "utf8");
    for (const route of RETIRED_HUB_ROUTES)
      if (content.includes(route)) found.push({ file: relative(directory, file), route });
  }
  return found;
}
