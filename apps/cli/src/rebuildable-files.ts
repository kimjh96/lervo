// Which files Git ignores in a worktree are known to be written again (ADR-0700). A name alone says
// nothing: what counts is the tracked file it is made from, or the mark the tool that made it left.
// Every other file may be somebody's only copy.
import { open, readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { holdsOnlyClaimHandler } from "@lervo/repository-knowledge";

/** Entries one look into an installed or built directory reads; past this, it is not known. */
const MAXIMUM_ENTRIES = 1_000_000;
const CARGO_MARK = "Signature: 8a477f597d28d172789f06886806bc55";
/** What an installer writes at the top of the `node_modules` it made. */
const INSTALLER_MARKS = [
  ".modules.yaml",
  ".package-lock.json",
  ".yarn-integrity",
  ".yarn-state.yml",
];
/** Claude Code's local settings, which Lervo writes for a hosted session. */
const LOCAL_SETTINGS = ".claude/settings.local.json";
/** What Lervo keeps in a worktree for its own use and writes again. */
const LERVO_OWN =
  /^\.lervo\/(?:run\/|state\/(?:cache|terminal-integration)\/|data\/repository-source-gate\.sqlite(?:-journal)?$)/u;
/** The worktree's workstream, of which closing keeps a copy. */
export const WORKSTREAM_FILE = ".lervo/state/workstreams/current.json";
/** What TypeScript writes for one source file. */
const COMPILED = /^(.*)\/dist\/(.+?)\.(?:d\.)?(?:[cm]?js|[cm]?ts)(?:\.map)?$/u;

const firstLine = async (path: string): Promise<string> => {
  const file = await open(path).catch(() => null);
  if (file === null) return "";
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(512), 0, 512, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await file.close();
  }
};

/** Whether the directory holds no other repository, as far as the bound allows to say. */
async function holdsNoRepository(directory: string): Promise<boolean> {
  const left = [directory];
  let seen = 0;
  for (let next = left.pop(); next !== undefined; next = left.pop())
    for (const entry of await readdir(next, { withFileTypes: true })) {
      seen += 1;
      if (entry.name === ".git" || seen > MAXIMUM_ENTRIES) return false;
      // A link is only removed itself; where it leads stays.
      if (entry.isDirectory()) left.push(resolve(next, entry.name));
    }
  return true;
}

/** Whether a directory Git ignores is one a tool made and makes again, as a whole. */
export async function rebuildableDirectory(
  worktree: string,
  path: string,
  tracked: ReadonlySet<string>,
): Promise<boolean> {
  const parts = path.split("/").filter((part) => part !== "");
  const name = parts.at(-1);
  const above = parts.slice(0, -1).join("/");
  const beside = (file: string) => tracked.has(above === "" ? file : `${above}/${file}`);
  const directory = resolve(worktree, path);
  const made =
    name === "node_modules"
      ? beside("package.json") &&
        (await readdir(directory)).some((entry) => INSTALLER_MARKS.includes(entry))
      : name === "target"
        ? beside("Cargo.toml") &&
          (await firstLine(resolve(directory, "CACHEDIR.TAG"))).startsWith(CARGO_MARK)
        : false;
  return made && holdsNoRepository(directory);
}

/** Whether one file Git ignores is known to be written again. */
export async function rebuildableFile(
  worktree: string,
  path: string,
  tracked: ReadonlySet<string>,
): Promise<boolean> {
  if (path === WORKSTREAM_FILE || LERVO_OWN.test(path)) return true;
  if (path === LOCAL_SETTINGS) {
    const text = await readFile(resolve(worktree, path), "utf8").catch(() => null);
    return text !== null && holdsOnlyClaimHandler(text);
  }
  if (path.endsWith(".tsbuildinfo"))
    return /^\{.*"version"/su.test(await firstLine(resolve(worktree, path)));
  const compiled = COMPILED.exec(path);
  if (compiled === null) return false;
  const [, home = "", name = ""] = compiled;
  return ["ts", "tsx", "mts", "cts"].some((kind) => tracked.has(`${home}/src/${name}.${kind}`));
}
