import { access, readFile, realpath } from "node:fs/promises";
import { basename, sep } from "node:path";
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";

const execute = promisify(execFile);
const TIMEOUT_MS = 3000;
/** `lsof` reads every process: well under a second at rest, several on a Mac under full load. */
const OPEN_FILES_TIMEOUT_MS = 10_000;
const WINDOWS_TASKLIST = "/mnt/c/Windows/System32/tasklist.exe";

/**
 * The checks that make an index lock provably abandoned. Each answers null when it cannot tell,
 * and an unknown answer never makes a lock stale: a lock Lervo cannot prove abandoned keeps the
 * ordinary `git_unavailable_or_busy` report.
 */
export interface GitLockObservation {
  /** Whether a program on this host has the lock file open, Windows Git included under WSL. */
  lockInUse(lock: string): Promise<boolean | null>;
  /** Whether the directory is on local storage, where no other host can hold the lock. */
  localStorage(directory: string): Promise<boolean | null>;
}

/** Who runs each Git process in `ps -o uid=,comm=` output. */
export function gitProcessUsers(listing: string): number[] {
  return listing.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(.+)$/u.exec(line);
    const command = basename(match?.[2]?.trim() ?? "");
    return command === "git" || command.startsWith("git-") ? [Number(match![1])] : [];
  });
}

/**
 * True when `hidepid` hides other users' processes, so an empty `ps` proves nothing. Null when
 * the mount table is unreadable, which is the case off Linux, where `ps` lists every process.
 */
export function processesHidden(mounts: string | null): boolean | null {
  if (mounts === null) return process.platform === "linux" ? null : false;
  return mounts
    .split("\n")
    .map((line) => line.split(" "))
    .some(
      ([, , type, options]) =>
        type === "proc" &&
        (options ?? "").split(",").some((option) => /^hidepid=(?!0$|off$)/u.test(option)),
    );
}

/** Whether `tasklist /FO CSV` output lists `git.exe`; a no-match notice lists nothing. */
export function windowsGitListed(stdout: string): boolean {
  return /^"git\.exe",/imu.test(stdout);
}

/** Whether `git.exe` runs on Windows, when this is WSL; false where there is no Windows side. */
async function windowsGitRunning(): Promise<boolean | null> {
  if (
    !(await access(WINDOWS_TASKLIST).then(
      () => true,
      () => false,
    ))
  )
    return false;
  try {
    const { stdout } = await execute(
      WINDOWS_TASKLIST,
      ["/FI", "IMAGENAME eq git.exe", "/NH", "/FO", "CSV"],
      { encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024 },
    );
    return windowsGitListed(stdout);
  } catch {
    return null;
  }
}

async function procMounts(): Promise<string | null> {
  return readFile("/proc/mounts", "utf8").catch(() => null);
}

/** How `lsof` ended: its exit code, or anything else when it was stopped or never ran. */
export interface OpenFileListing {
  code: unknown;
  stdout: string;
  stderr: string;
}

/**
 * Whether a program has the lock open, as `lsof` lists it. Git keeps an index lock open from
 * creating it until it has written the new index, so an empty lock nobody has open belongs to no
 * running command. `lsof` exits 1 both when nobody does and when it fails; only a failure writes
 * an error.
 */
export function lockListedOpen({ code, stdout, stderr }: OpenFileListing): boolean | null {
  if (/^p\d+$/mu.test(stdout)) return true;
  return code === 1 && stdout === "" && stderr === "" ? false : null;
}

async function lockOpen(lock: string): Promise<boolean | null> {
  return execute("lsof", ["-n", "-P", "-w", "-F", "p", "--", lock], {
    encoding: "utf8",
    timeout: OPEN_FILES_TIMEOUT_MS,
    maxBuffer: 1024 * 1024,
  }).then(
    ({ stdout, stderr }) => lockListedOpen({ code: 0, stdout, stderr }),
    (error: Partial<OpenFileListing>) =>
      lockListedOpen({
        code: error.code,
        stdout: error.stdout ?? "",
        stderr: error.stderr ?? "",
      }),
  );
}

/** What this host shows about an index lock; null marks a question it could not answer. */
export interface IndexLockEvidence {
  /** Whether a program Lervo can inspect has the lock open. */
  open: boolean | null;
  /** The user of each running Git process. */
  gitUsers: readonly number[] | null;
  /** Whether other users' processes are hidden from the process list. */
  hidden: boolean | null;
  /** Whether Git runs on the Windows side, whose open files cannot be read from here. */
  windowsGit: boolean | null;
  /** The user Lervo runs as; root can inspect every process. */
  user: number;
}

/**
 * Whether the lock is in use. A running Git process counts only when its open files cannot be
 * read: one of another user, one on Windows, or any of them when `lsof` gave no answer.
 */
export function indexLockInUse(evidence: IndexLockEvidence): boolean | null {
  const { open, gitUsers, hidden, windowsGit, user } = evidence;
  if (open === true || windowsGit === true) return true;
  if (gitUsers === null || hidden !== false || windowsGit === null) return null;
  const unread =
    open === null ? gitUsers : gitUsers.filter((owner) => user !== 0 && owner !== user);
  return unread.length === 0 ? false : null;
}

async function lockInUse(lock: string): Promise<boolean | null> {
  const user = process.getuid?.();
  if (user === undefined) return null;
  const [open, gitUsers, hidden, windowsGit] = await Promise.all([
    lockOpen(lock),
    execute("ps", ["-A", "-o", "uid=,comm="], {
      encoding: "utf8",
      timeout: TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
    }).then(
      ({ stdout }) => gitProcessUsers(stdout),
      () => null,
    ),
    procMounts().then(processesHidden),
    windowsGitRunning(),
  ]);
  return indexLockInUse({ open, gitUsers, hidden, windowsGit, user });
}

/** Linux file system types another machine can share, where its Git may hold the lock. */
const SHARED_TYPES = /^(nfs4?|cifs|smb3?|smbfs|9p|ceph|glusterfs|afs|lustre|virtiofs|fuse\..*)$/u;

function unescapeMountPoint(value: string): string {
  return value.replace(/\\([0-7]{3})/gu, (_match, octal: string) =>
    String.fromCharCode(Number.parseInt(octal, 8)),
  );
}

function within(path: string, mountPoint: string): boolean {
  return mountPoint === "/" || path === mountPoint || path.startsWith(`${mountPoint}${sep}`);
}

/** The deepest mount containing `path` from `/proc/mounts`, as its file system type. */
export function linuxMountType(mounts: string, path: string): string | null {
  let best: { point: string; type: string } | null = null;
  for (const line of mounts.split("\n")) {
    const [, rawPoint, type] = line.split(" ");
    if (rawPoint === undefined || type === undefined) continue;
    const point = unescapeMountPoint(rawPoint);
    if (within(path, point) && (best === null || point.length > best.point.length))
      best = { point, type };
  }
  return best?.type ?? null;
}

/** The deepest mount containing `path` from BSD `mount` output: whether it is flagged `local`. */
async function bsdMountLocal(path: string): Promise<boolean | null> {
  const { stdout } = await execute("mount", [], { encoding: "utf8", timeout: TIMEOUT_MS });
  let best: { point: string; local: boolean } | null = null;
  for (const line of stdout.split("\n")) {
    const match = /^.+? on (.+) \(([^)]*)\)$/u.exec(line);
    if (match === null) continue;
    const point = match[1]!;
    const local = match[2]!.split(", ").includes("local");
    if (within(path, point) && (best === null || point.length > best.point.length))
      best = { point, local };
  }
  return best?.local ?? null;
}

export async function localStorage(directory: string): Promise<boolean | null> {
  try {
    const path = await realpath(directory);
    const mounts = await procMounts();
    if (mounts !== null) {
      const type = linuxMountType(mounts, path);
      return type === null ? null : !SHARED_TYPES.test(type);
    }
    return await bsdMountLocal(path);
  } catch {
    return null;
  }
}

export const hostGitLockObservation: GitLockObservation = { lockInUse, localStorage };
