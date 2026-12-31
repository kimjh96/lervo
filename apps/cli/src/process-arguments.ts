// What the processes of this host were started with: their arguments, and their environment, where
// a shell that activated an environment names it. The text stays in memory and goes nowhere else,
// because an environment can hold secrets.
import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { promisify } from "node:util";

const execute = promisify(execFile);
/** Enough for the arguments and environments of every process on a busy host. */
const MAX_PS_OUTPUT_BYTES = 64 * 1024 * 1024;

/** What one process was started with, in one text; its parts are not told apart on macOS. */
export interface StartedWith {
  readonly pid: number;
  readonly text: string;
}

/** What parts the paths in such a text. A path may hold one of these itself. */
export const BETWEEN_PATHS = /[\0\s:=,;"']+/u;

/** Linux's answers for a process that ended, and for one of another user. */
const HIDDEN = new Set(["ENOENT", "ESRCH", "EACCES", "EPERM"]);

/** Such a process shows nothing; any other failure leaves unknown what is in use, and rejects. */
function hidden(error: NodeJS.ErrnoException): string {
  if (HIDDEN.has(error.code ?? "")) return "";
  throw error;
}

async function procTexts(): Promise<StartedWith[]> {
  const pids = (await readdir("/proc")).filter((name) => /^\d+$/u.test(name));
  return Promise.all(
    pids.map(async (pid) => {
      const read = (name: string) => readFile(`/proc/${pid}/${name}`, "utf8").catch(hidden);
      return { pid: Number(pid), text: `${await read("cmdline")}\0${await read("environ")}` };
    }),
  );
}

async function psTexts(): Promise<StartedWith[]> {
  const { stdout } = await execute("ps", ["-Eaxww", "-o", "pid=,args="], {
    encoding: "utf8",
    // `ps` spells letters outside ASCII as they are only in such a locale. It gets nothing else of
    // this process's environment, or it would name the paths of it as in use.
    env: { PATH: process.env.PATH, LC_ALL: "en_US.UTF-8" },
    maxBuffer: MAX_PS_OUTPUT_BYTES,
  });
  return stdout.split("\n").flatMap((line) => {
    const [, pid, text] = /^\s*(\d+)\s(.*)$/u.exec(line) ?? [];
    return pid === undefined ? [] : [{ pid: Number(pid), text: text! }];
  });
}

/** What every other process was started with. */
export const startedWith = async (): Promise<StartedWith[]> =>
  (await (process.platform === "linux" ? procTexts() : psTexts())).filter(
    ({ pid }) => pid !== process.pid,
  );
