// Which directories Git ignores in a finished conversation's worktree the tool that made them marked
// as its own (ADR-0700, ADR-0703): a `node_modules` its installer marked, or pnpm's lockfile names
// for a package of its workspace, and a directory with a valid cache directory tag. A name says
// nothing, and a directory with another repository inside is never one.
import { access, open, readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

/** The signature a cache directory's tag starts with (bford.info/cachedir). */
const CACHE_SIGNATURE = "Signature: 8a477f597d28d172789f06886806bc55";
/** What an installer writes at the top of the `node_modules` it made. */
const INSTALLER_MARKS = [
  ".modules.yaml",
  ".package-lock.json",
  ".yarn-integrity",
  ".yarn-state.yml",
];
/** Entries one look into a marked directory reads; past this, it is not known. */
const MAXIMUM_ENTRIES = 1_000_000;

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

async function tagged(directory: string): Promise<boolean> {
  const file = await open(resolve(directory, "CACHEDIR.TAG")).catch(() => null);
  if (file === null) return false;
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(64), 0, 64, 0);
    return buffer.subarray(0, bytesRead).toString("utf8").startsWith(CACHE_SIGNATURE);
  } finally {
    await file.close();
  }
}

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

/** The importers a pnpm lockfile names: the top-level keys under `importers:`, `.` the root. */
function lockfileImporters(lock: string): string[] {
  const rows = lock.split("\n");
  const start = rows.indexOf("importers:");
  const found: string[] = [];
  if (start === -1) return found;
  for (const line of rows.slice(start + 1)) {
    if (/^\S/u.test(line)) break;
    const key = /^ {2}([^\s'"][^:]*|'[^']*'|"[^"]*"):\s*$/u.exec(line)?.[1];
    if (key !== undefined) found.push(key.replace(/^['"]|['"]$/gu, ""));
  }
  return found;
}

/**
 * The packages pnpm installed for in this worktree's workspace: those the lockfile it keeps in the
 * root's marked `node_modules` names. A package's own `node_modules` carries no mark of its own.
 */
async function pnpmInstalled(worktree: string): Promise<ReadonlySet<string>> {
  const modules = resolve(worktree, "node_modules");
  if (!(await exists(resolve(modules, ".modules.yaml")))) return new Set();
  const lock = await readFile(resolve(modules, ".pnpm", "lock.yaml"), "utf8").catch(() => null);
  return new Set(lock === null ? [] : lockfileImporters(lock));
}

/**
 * Whether a directory Git ignores is a package's build output from before the build tagged it:
 * a `dist/` beside a tracked `package.json`, with no other repository inside. Only a close again
 * of a worktree whose commit the default branch holds carries it out (ADR-0703).
 */
export async function untaggedBuildOutput(
  worktree: string,
  tracked: ReadonlySet<string>,
  path: string,
): Promise<boolean> {
  const parts = path.split("/").filter((part) => part !== "");
  const owner = parts.slice(0, -1).join("/");
  return (
    parts.at(-1) === "dist" &&
    tracked.has(owner === "" ? "package.json" : `${owner}/package.json`) &&
    (await holdsNoRepository(resolve(worktree, path)))
  );
}

/**
 * Tells whether the tool that made a directory Git ignores in the worktree marked it as one it
 * makes again; `tracked` holds the paths Git tracks there.
 */
export async function toolMarks(
  worktree: string,
  tracked: ReadonlySet<string>,
): Promise<(path: string) => Promise<boolean>> {
  const installedFor = await pnpmInstalled(worktree);
  return async (path) => {
    const directory = resolve(worktree, path);
    const parts = path.split("/").filter((part) => part !== "");
    const owner = parts.slice(0, -1).join("/");
    const installed =
      parts.at(-1) === "node_modules" &&
      tracked.has(owner === "" ? "package.json" : `${owner}/package.json`) &&
      (installedFor.has(owner === "" ? "." : owner) ||
        (await readdir(directory)).some((entry) => INSTALLER_MARKS.includes(entry)));
    return (installed || (await tagged(directory))) && (await holdsNoRepository(directory));
  };
}
