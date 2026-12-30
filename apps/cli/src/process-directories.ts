// Where the processes of this host work, from the process table: what tells whether a worktree is
// in use.
import { execFile } from "node:child_process";
import { readdir, readlink } from "node:fs/promises";
import { dirname, sep } from "node:path";
import { promisify } from "node:util";

import { CommandFailure } from "./command-error-output.js";

const execute = promisify(execFile);
/** Enough for the working directories, or the open files, of every process on a busy host. */
const MAX_LSOF_OUTPUT_BYTES = 16 * 1024 * 1024;

/** What `lsof` writes for a byte or character it does not print, beside `\xNN` and `^X`. */
const LSOF_ESCAPES: Readonly<Record<string, string>> = {
  "\\": "\\",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};

/**
 * The paths a name `lsof` printed may stand for. It writes a control character as `^X`, and a caret
 * in a name reads the same, so such a name stands for both.
 */
function printedPaths(name: string): string[] {
  const bytes: Buffer[] = [];
  let rest = 0;
  for (const escape of name.matchAll(/\\(?:x([0-9a-f]{2})|([\\bfnrt]))/gu)) {
    const [text, byte, letter] = escape;
    bytes.push(Buffer.from(name.slice(rest, escape.index)));
    bytes.push(byte === undefined ? Buffer.from(LSOF_ESCAPES[letter!]!) : Buffer.from(byte, "hex"));
    rest = escape.index + text.length;
  }
  bytes.push(Buffer.from(name.slice(rest)));
  const path = Buffer.concat(bytes).toString("utf8");
  const control = path.replace(/\^([?-_])/gu, (_, letter: string) =>
    String.fromCharCode(letter.charCodeAt(0) ^ 0x40),
  );
  return control === path ? [path] : [path, control];
}

/** The paths `lsof -F pn` lists, without this process's own. */
function listedPaths(stdout: string): string[] {
  const directories: string[] = [];
  let own = false;
  for (const line of stdout.split("\n")) {
    if (line.startsWith("p")) own = Number(line.slice(1)) === process.pid;
    else if (line.startsWith("n") && !own) directories.push(...printedPaths(line.slice(1)));
  }
  return directories;
}

/** Where the links under `/proc` of every other process lead. */
async function procLinks(linksOf: (process: string) => Promise<string[]>): Promise<string[]> {
  const pids = (await readdir("/proc")).filter((name) => /^\d+$/u.test(name));
  const paths = await Promise.all(
    pids
      .filter((pid) => Number(pid) !== process.pid)
      .map(async (pid) => {
        const links = await linksOf(`/proc/${pid}`);
        return Promise.all(links.map((link) => readlink(link).catch(() => null)));
      }),
  );
  return paths.flat().filter((path): path is string => path !== null);
}

/** What `lsof` lists with these arguments. */
async function lsofPaths(select: readonly string[]): Promise<string[]> {
  try {
    const { stdout } = await execute("lsof", [...select, "-F", "pn"], {
      encoding: "utf8",
      // One spelling for `printedPaths` to read, whatever locale this process has, or none.
      env: { ...process.env, LC_ALL: "C" },
      maxBuffer: MAX_LSOF_OUTPUT_BYTES,
    });
    return listedPaths(stdout);
  } catch (error) {
    // lsof exits 1 when it lists nothing, and its output still holds whatever it found.
    const stdout = (error as { stdout?: unknown }).stdout;
    if (typeof stdout === "string" && stdout.length > 0) return listedPaths(stdout);
    throw new CommandFailure(
      "workspace_use_unverifiable",
      "Lervo could not list the working directories of this host's processes, so it does not retire the workspace.",
    );
  }
}

/**
 * The working directory of every other process. Linux and WSL read `/proc`; macOS asks `lsof`,
 * which every macOS installs. A host that offers neither cannot tell, so retiring refuses.
 */
export const processDirectories = (): Promise<string[]> =>
  process.platform === "linux"
    ? procLinks(async (own) => [`${own}/cwd`])
    : lsofPaths(["-a", "-d", "cwd"]);

/** The working directory, the program, and the open files of every other process. */
const processPaths = (): Promise<string[]> =>
  process.platform === "linux"
    ? procLinks(async (own) => {
        const open = await readdir(`${own}/fd`).catch(() => []);
        return [`${own}/cwd`, `${own}/exe`, ...open.map((name) => `${own}/fd/${name}`)];
      })
    : lsofPaths(["-n", "-P"]);

/** Tells whether a process works in a directory, a real path, or has a file inside it open. */
export async function directoriesInUse(): Promise<(directory: string) => boolean> {
  const used = new Set<string>();
  for (const path of await processPaths()) {
    if (!path.startsWith(sep)) continue;
    for (let at = path.normalize("NFC"); !used.has(at); at = dirname(at)) used.add(at);
  }
  return (directory) => used.has(directory.normalize("NFC"));
}

/**
 * Whether one of the directories is `directory`, a real path, or lies inside it. The file system may
 * spell an accented or Korean name composed or decomposed, so both compare as one.
 */
export function worksIn(directories: readonly string[], directory: string): boolean {
  const place = directory.normalize("NFC");
  return directories.some((listed) => {
    const path = listed.normalize("NFC");
    return path === place || path.startsWith(`${place}${sep}`);
  });
}
