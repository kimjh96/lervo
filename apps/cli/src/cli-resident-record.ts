// ADR-0685: each long-lived `lervo` process records which CLI it loaded when it starts, so
// attention and `lervo upgrade` can name a resident that keeps running older code after an install.
// The command line shows only the `lervo` link, so nothing else proves what a resident loaded.
import { createProcessObserver, type ProcessObservation } from "@lervo/node-work-admission";
import { defaultRepositoryRegistryPath } from "@lervo/repository-registry";
import { lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";

import { runningCliInstallRoot } from "./cli-install-pointer.js";
import { PROCESS_BIRTH_IDENTITY } from "./node-runtime-process-binding.js";
import { readCliPackageVersion } from "./version-command.js";

/** The long-lived CLI commands that record themselves. */
export const CLI_RESIDENT_KINDS = [
  "application_serve",
  "knowledge_worker",
  "knowledge_host_worker",
  "host_follow",
] as const;
export type CliResidentKind = (typeof CLI_RESIDENT_KINDS)[number];

/** One `<state>/cli-residents/<pid>.json` record, written by the resident itself. */
export interface CliResidentRecord {
  schemaVersion: 1;
  resident: CliResidentKind;
  processId: number;
  /** The birth identity `@lervo/node-work-admission` observes; a reused pid has another one. */
  processIdentity: string;
  cliVersion: string;
  /** The physical package root the process loaded; the only path a record holds. */
  installDirectory: string;
  startedAt: string;
}

/** Records kept at most; a resident that finds the directory full starts unrecorded. */
export const MAXIMUM_CLI_RESIDENT_RECORDS = 64;
/** Directory entries read at most before an inspection refuses the directory. */
const MAXIMUM_DIRECTORY_ENTRIES = 256;
const MAXIMUM_RECORD_BYTES = 4096;
const RECORD_NAME = /^[1-9][0-9]{0,9}\.json$/u;
const VERSION = /^\d+\.\d+\.\d+$/u;

export function cliResidentsDirectory(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(defaultRepositoryRegistryPath(environment)), "cli-residents");
}

/** Validates one record against its file name; anything else throws. */
export function parseCliResidentRecord(text: string, processId: number): CliResidentRecord {
  const value = JSON.parse(text) as Partial<CliResidentRecord> | null;
  if (
    value?.schemaVersion !== 1 ||
    !CLI_RESIDENT_KINDS.includes(value.resident as CliResidentKind) ||
    value.processId !== processId ||
    typeof value.processIdentity !== "string" ||
    !PROCESS_BIRTH_IDENTITY.test(value.processIdentity) ||
    typeof value.cliVersion !== "string" ||
    !VERSION.test(value.cliVersion) ||
    typeof value.installDirectory !== "string" ||
    !isAbsolute(value.installDirectory) ||
    typeof value.startedAt !== "string" ||
    !Number.isFinite(Date.parse(value.startedAt))
  )
    throw new Error("Invalid CLI resident record.");
  return value as CliResidentRecord;
}

/** A record file, or why it proves nothing. */
export type CliResidentRecordReading =
  { status: "read"; record: CliResidentRecord } | { status: "unreadable"; processId: number };

/** Every record in the directory; a missing directory has none. Refuses an unsafe directory. */
export async function readCliResidentRecords(
  directory: string,
): Promise<CliResidentRecordReading[]> {
  const info = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (info === null) return [];
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error("Unsafe CLI resident directory.");
  const names = await readdir(directory);
  if (names.length > MAXIMUM_DIRECTORY_ENTRIES)
    throw new Error("CLI resident directory capacity exceeded.");
  const readings: CliResidentRecordReading[] = [];
  for (const name of names.filter((entry) => RECORD_NAME.test(entry))) {
    const processId = Number(name.slice(0, -".json".length));
    try {
      const path = resolve(directory, name);
      const file = await lstat(path);
      if (!file.isFile() || file.size > MAXIMUM_RECORD_BYTES) throw new Error("Unsafe record.");
      readings.push({
        status: "read",
        record: parseCliResidentRecord(await readFile(path, "utf8"), processId),
      });
    } catch {
      readings.push({ status: "unreadable", processId });
    }
  }
  return readings;
}

/** Whether a record's process is gone: absent, or its pid now names a process born later. */
function gone(reading: CliResidentRecordReading, observe: (pid: number) => ProcessObservation) {
  const processId = reading.status === "read" ? reading.record.processId : reading.processId;
  const observed = observe(processId);
  if (observed.status === "absent") return true;
  return (
    reading.status === "read" &&
    observed.status === "present" &&
    observed.identity !== reading.record.processIdentity
  );
}

export interface RecordCliResidentOptions {
  directory?: string;
  installDirectory?: () => Promise<string | null>;
  version?: () => string;
  observeProcess?: (pid: number) => ProcessObservation;
  processId?: number;
  now?: () => Date;
}

/**
 * Writes this process's record and returns the function that removes it. A process that does not
 * run from a built CLI package, or whose birth cannot be observed, writes nothing. Records of
 * processes that are gone are removed first, so the directory stays bounded.
 */
export async function recordCliResident(
  resident: CliResidentKind,
  options: RecordCliResidentOptions = {},
): Promise<() => Promise<void>> {
  const installDirectory = await (options.installDirectory ?? runningCliInstallRoot)();
  if (installDirectory === null) return async () => {};
  const observe = options.observeProcess ?? createProcessObserver();
  const processId = options.processId ?? process.pid;
  const own = observe(processId);
  if (own.status !== "present") return async () => {};
  const directory = options.directory ?? cliResidentsDirectory();
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const readings = await readCliResidentRecords(directory);
  let kept = 0;
  for (const reading of readings) {
    const pid = reading.status === "read" ? reading.record.processId : reading.processId;
    if (pid === processId || gone(reading, observe))
      await rm(resolve(directory, `${pid}.json`), { force: true });
    else kept += 1;
  }
  if (kept >= MAXIMUM_CLI_RESIDENT_RECORDS) return async () => {};
  const record: CliResidentRecord = {
    schemaVersion: 1,
    resident,
    processId,
    processIdentity: own.identity,
    cliVersion: (options.version ?? readCliPackageVersion)(),
    installDirectory,
    startedAt: (options.now?.() ?? new Date()).toISOString(),
  };
  const path = resolve(directory, `${processId}.json`);
  await writeFile(path, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: "wx" });
  return async () => {
    await rm(path, { force: true });
  };
}

/**
 * Runs a resident's work while its record exists. Recording never stops a resident from
 * starting: a failed record leaves it unknown to inspections, never reported as current.
 */
export async function asCliResident<T>(
  resident: CliResidentKind,
  run: () => Promise<T>,
  options?: RecordCliResidentOptions,
): Promise<T> {
  const release = await recordCliResident(resident, options).catch(() => async () => {});
  try {
    return await run();
  } finally {
    await release().catch(() => undefined);
  }
}
