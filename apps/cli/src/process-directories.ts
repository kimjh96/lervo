// Where the processes of this host work, from the process table: what tells whether a worktree is
// in use.
import { execFile } from "node:child_process";
import { readdir, readlink, realpath } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { promisify } from "node:util";

import { CommandFailure } from "./command-error-output.js";
import { BETWEEN_PATHS, startedWith, type StartedWith } from "./process-arguments.js";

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

interface ProcessFile {
  readonly pid: number;
  readonly path: string;
  /** Whether it is where the process works. */
  readonly cwd: boolean;
}

/** The files `lsof -F pfn` lists, without this process's own. */
function listedFiles(stdout: string): ProcessFile[] {
  const files: ProcessFile[] = [];
  let pid = process.pid;
  let cwd = false;
  for (const line of stdout.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("f")) cwd = line === "fcwd";
    else if (line.startsWith("n") && pid !== process.pid)
      files.push(...printedPaths(line.slice(1)).map((path) => ({ pid, path, cwd })));
  }
  return files;
}

/** Where the links under `/proc` of every other process lead; `cwd` is the first of them. */
async function procFiles(
  linksOf: (process: string) => Promise<string[]> = async () => [],
): Promise<ProcessFile[]> {
  const pids = (await readdir("/proc")).filter((name) => /^\d+$/u.test(name)).map(Number);
  const files = await Promise.all(
    pids
      .filter((pid) => pid !== process.pid)
      .map(async (pid) => {
        const links = ["cwd", ...(await linksOf(`/proc/${pid}`))];
        return Promise.all(
          links.map(async (link) => {
            const path = await readlink(`/proc/${pid}/${link}`).catch(() => null);
            return path === null ? null : { pid, path, cwd: link === "cwd" };
          }),
        );
      }),
  );
  return files.flat().filter((file) => file !== null);
}

/** What `lsof` lists with these arguments. */
async function lsofFiles(select: readonly string[]): Promise<ProcessFile[]> {
  try {
    const { stdout } = await execute("lsof", [...select, "-F", "pfn"], {
      encoding: "utf8",
      // One spelling for `printedPaths` to read, whatever locale this process has, or none.
      env: { ...process.env, LC_ALL: "C" },
      maxBuffer: MAX_LSOF_OUTPUT_BYTES,
    });
    return listedFiles(stdout);
  } catch (error) {
    // lsof exits 1 when it lists nothing, and its output still holds whatever it found.
    const stdout = (error as { stdout?: unknown }).stdout;
    if (typeof stdout === "string" && stdout.length > 0) return listedFiles(stdout);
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
export const processDirectories = async (): Promise<string[]> =>
  (await (process.platform === "linux" ? procFiles() : lsofFiles(["-a", "-d", "cwd"]))).map(
    ({ path }) => path,
  );

/** The working directory, the program, and the open files of every other process. */
const processFiles = (): Promise<ProcessFile[]> =>
  process.platform === "linux"
    ? procFiles(async (own) => {
        const open = await readdir(`${own}/fd`).catch(() => []);
        return ["exe", ...open.map((name) => `fd/${name}`)];
      })
    : lsofFiles(["-n", "-P"]);

/** The paths the processes were started with, as they are written and where their links lead. */
async function startPaths(
  started: readonly StartedWith[],
  files: readonly ProcessFile[],
): Promise<string[]> {
  const works = new Map(files.filter(({ cwd }) => cwd).map(({ pid, path }) => [pid, path]));
  const paths = new Set<string>();
  for (const { pid, text } of started)
    for (const word of new Set(text.split(BETWEEN_PATHS)))
      if (word !== "") paths.add(resolve(works.get(pid) ?? sep, word));
  // The program of an environment is itself a link out of it, so only the directory is followed.
  // Most words are no path at all; those stay as they are written.
  const directories = new Set([...paths].map((path) => dirname(path)));
  const real = await Promise.all([...directories].map((path) => realpath(path).catch(() => path)));
  return [...paths, ...real];
}

/**
 * Tells whether a process uses a directory, a real path: it works inside, has a file in it open, or
 * was started with a path in it. A program that runs from an environment shows only the last.
 */
export async function directoriesInUse(): Promise<(directory: string) => boolean> {
  // First, because the other listing is a process with this one's environment.
  const started = await startedWith();
  const files = await processFiles();
  const used = new Set<string>();
  for (const path of [...files.map((file) => file.path), ...(await startPaths(started, files))]) {
    if (!path.startsWith(sep)) continue;
    for (let at = path.normalize("NFC"); !used.has(at); at = dirname(at)) used.add(at);
  }
  return (directory) => {
    const path = directory.normalize("NFC");
    if (used.has(path)) return true;
    // Such a path is in pieces among the words, so it is looked for as it stands.
    return (
      BETWEEN_PATHS.test(path) && started.some(({ text }) => text.normalize("NFC").includes(path))
    );
  };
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
