import { open, readdir, readlink } from "node:fs/promises";

import { execFile } from "@lervo/bounded-process";

/**
 * ADR-0665: one live process as install retention sees it. `files` are texts naming what it has
 * open or mapped, its executable, and its working directory, where the platform shows them. No
 * start time is kept: on WSL2 `ps` derives it from boot time, which jumps after the host sleeps.
 */
export interface HostProcess {
  pid: number;
  command: string;
  files: string[];
}

/** One `ps -axww -o pid=,command=` snapshot, read at most once per retention run. */
export type ReadProcessTable = () => Promise<string>;

const MAXIMUM_OUTPUT = 16 * 1024 * 1024;
const MAXIMUM_DESCRIPTORS = 4096;
const MAXIMUM_MAPS_BYTES = 4 * 1024 * 1024;
const MAPS_CHUNK_BYTES = 64 * 1024;
const commandTimeoutMilliseconds = 10_000;
/** The whole inspection must finish within this, or retention keeps every install. */
export const PROCESS_INSPECTION_DEADLINE_MILLISECONDS = 20_000;
const tablePattern = /^\s*(\d+)\s(.*)$/u;
/** Only processes that may run a Lervo install need their open files read. */
const candidatePattern = /node|lervo|claude/iu;

const run = (command: string, args: string[]) =>
  new Promise<string>((resolvePromise, reject) => {
    execFile(
      command,
      args,
      {
        encoding: "utf8",
        maxBuffer: MAXIMUM_OUTPUT,
        timeout: commandTimeoutMilliseconds,
        env: { ...process.env, LC_ALL: "C" },
      },
      (error, stdout) => {
        // lsof exits 1 when one of the named processes ended meanwhile; its output still holds.
        if (error === null || (typeof error.code === "number" && stdout !== "")) {
          resolvePromise(stdout);
          return;
        }
        reject(error);
      },
    );
  });

/** The production snapshot; runtime retention reads the same `pid command` lines. */
export const readHostProcessTable: ReadProcessTable = () =>
  run("/bin/ps", ["-axww", "-o", "pid=,command="]);

/** Caches one snapshot so install and runtime retention share a single `ps` call. */
export function sharedProcessTable(read: ReadProcessTable): ReadProcessTable {
  let snapshot: Promise<string> | null = null;
  return () => (snapshot ??= read());
}

export function parseProcessTable(output: string): HostProcess[] {
  const processes: HostProcess[] = [];
  for (const line of output.split("\n")) {
    const match = tablePattern.exec(line);
    if (match !== null)
      processes.push({ pid: Number(match[1]), command: match[2] ?? "", files: [] });
  }
  return processes;
}

/** Whether a process may run a Lervo install, so its open and mapped files are worth reading. */
export const mayRunLervo = (entry: HostProcess) => candidatePattern.test(entry.command);

const ignorable = (error: unknown) =>
  ["ENOENT", "EACCES", "EPERM", "ESRCH", "EINVAL"].includes(
    (error as NodeJS.ErrnoException).code ?? "",
  );

/** Reads `/proc/<pid>/maps` in chunks up to the byte cap, never the whole file at once. */
async function readMaps(path: string): Promise<string> {
  const handle = await open(path, "r");
  try {
    const chunks: Buffer[] = [];
    let total = 0;
    while (total < MAXIMUM_MAPS_BYTES) {
      const buffer = Buffer.alloc(Math.min(MAPS_CHUNK_BYTES, MAXIMUM_MAPS_BYTES - total));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      chunks.push(buffer.subarray(0, bytesRead));
      total += bytesRead;
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    await handle.close();
  }
}

async function procFiles(pid: number): Promise<string[]> {
  const files: string[] = [];
  const add = async (read: () => Promise<string>) => {
    try {
      files.push(await read());
    } catch (error) {
      if (!ignorable(error)) throw error;
    }
  };
  await add(() => readlink(`/proc/${pid}/exe`));
  await add(() => readlink(`/proc/${pid}/cwd`));
  await add(() => readMaps(`/proc/${pid}/maps`));
  const descriptors = await readdir(`/proc/${pid}/fd`).catch((error: unknown) => {
    if (ignorable(error)) return [] as string[];
    throw error;
  });
  for (const descriptor of descriptors.slice(0, MAXIMUM_DESCRIPTORS))
    await add(() => readlink(`/proc/${pid}/fd/${descriptor}`));
  return files;
}

/** `lsof -Fn` field output: one `n<path>` line per open, mapped, or working-directory file. */
async function lsofFiles(pids: readonly number[]): Promise<Map<number, string[]>> {
  const files = new Map<number, string[]>();
  if (pids.length === 0) return files;
  const output = await run("lsof", ["-n", "-P", "-w", "-F", "pn", "-p", pids.join(",")]);
  let pid = 0;
  for (const line of output.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n")) files.set(pid, [...(files.get(pid) ?? []), line.slice(1)]);
  }
  return files;
}

async function withDeadline<T>(operation: Promise<T>, milliseconds: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Host process inspection passed its deadline.")),
      milliseconds,
    );
    timer.unref();
  });
  try {
    return await Promise.race([operation, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Reads the open and mapped files of every process in the snapshot that may run Lervo: `/proc`
 * on Linux, one bounded `lsof` on macOS. Processes that ended or belong to another user are
 * skipped; any other failure, or passing the deadline, throws so retention keeps every install.
 */
export async function observeHostProcesses(
  platform: NodeJS.Platform,
  readTable: ReadProcessTable,
  deadline: number = PROCESS_INSPECTION_DEADLINE_MILLISECONDS,
): Promise<HostProcess[]> {
  if (platform !== "darwin" && platform !== "linux")
    throw new Error("Host process inspection is unavailable.");
  return withDeadline(
    (async () => {
      const processes = parseProcessTable(await readTable());
      const candidates = processes.filter(mayRunLervo);
      if (platform === "linux") {
        for (const candidate of candidates) candidate.files = await procFiles(candidate.pid);
        return processes;
      }
      const opened = await lsofFiles(candidates.map((entry) => entry.pid));
      for (const candidate of candidates) candidate.files = opened.get(candidate.pid) ?? [];
      return processes;
    })(),
    deadline,
  );
}
