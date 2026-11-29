import { execFile } from "node:child_process";
import { readFile, readdir, readlink } from "node:fs/promises";

/**
 * ADR-0665: one live process as install retention sees it. `startedAt` is its start in epoch
 * milliseconds, or null when ps did not report one. `files` are texts naming what it has open or
 * mapped, its executable, and its working directory, where the platform shows them.
 */
export interface HostProcess {
  pid: number;
  startedAt: number | null;
  command: string;
  files: string[];
}

const MAXIMUM_OUTPUT = 16 * 1024 * 1024;
const MAXIMUM_DESCRIPTORS = 4096;
const MAXIMUM_MAPS_BYTES = 4 * 1024 * 1024;
const commandTimeoutMilliseconds = 10_000;
const startPattern = /^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s(.*)$/u;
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

/** Parses `ps -o pid=,lstart=,command=`; lstart is local time, in the C locale's format. */
export function parseProcessTable(output: string): HostProcess[] {
  const processes: HostProcess[] = [];
  for (const line of output.split("\n")) {
    const match = startPattern.exec(line);
    if (match === null) continue;
    const startedAt = Date.parse((match[2] ?? "").replaceAll(/\s+/gu, " "));
    processes.push({
      pid: Number(match[1]),
      startedAt: Number.isFinite(startedAt) ? startedAt : null,
      command: match[3] ?? "",
      files: [],
    });
  }
  return processes;
}

const ignorable = (error: unknown) =>
  ["ENOENT", "EACCES", "EPERM", "ESRCH", "EINVAL"].includes(
    (error as NodeJS.ErrnoException).code ?? "",
  );

async function procFiles(pid: number): Promise<string[]> {
  const paths: string[] = [];
  const add = async (read: () => Promise<string>) => {
    try {
      paths.push(await read());
    } catch (error) {
      if (!ignorable(error)) throw error;
    }
  };
  await add(() => readlink(`/proc/${pid}/exe`));
  await add(() => readlink(`/proc/${pid}/cwd`));
  await add(async () => {
    const maps = await readFile(`/proc/${pid}/maps`, "utf8");
    return maps.slice(0, MAXIMUM_MAPS_BYTES);
  });
  const descriptors = await readdir(`/proc/${pid}/fd`).catch((error: unknown) => {
    if (ignorable(error)) return [] as string[];
    throw error;
  });
  for (const descriptor of descriptors.slice(0, MAXIMUM_DESCRIPTORS))
    await add(() => readlink(`/proc/${pid}/fd/${descriptor}`));
  return paths;
}

/** `lsof -Fn` field output: one `n<path>` line per open, mapped, or working-directory file. */
async function lsofFiles(pids: readonly number[]): Promise<Map<number, string[]>> {
  const paths = new Map<number, string[]>();
  if (pids.length === 0) return paths;
  const output = await run("lsof", ["-n", "-P", "-w", "-F", "pn", "-p", pids.join(",")]);
  let pid = 0;
  for (const line of output.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n")) paths.set(pid, [...(paths.get(pid) ?? []), line.slice(1)]);
  }
  return paths;
}

/**
 * Reads every process with its start time, then the open and mapped files of the ones that may
 * run Lervo: `/proc` on Linux, one bounded `lsof` on macOS. Any failure except a process that
 * ended or belongs to another user throws, so retention keeps every install.
 */
export async function observeHostProcesses(platform: NodeJS.Platform): Promise<HostProcess[]> {
  if (platform !== "darwin" && platform !== "linux")
    throw new Error("Host process inspection is unavailable.");
  const processes = parseProcessTable(
    await run("/bin/ps", ["-axww", "-o", "pid=,lstart=,command="]),
  );
  const candidates = processes.filter((entry) => candidatePattern.test(entry.command));
  if (platform === "linux") {
    for (const candidate of candidates) candidate.files = await procFiles(candidate.pid);
    return processes;
  }
  const open = await lsofFiles(candidates.map((entry) => entry.pid));
  for (const candidate of candidates) candidate.files = open.get(candidate.pid) ?? [];
  return processes;
}
