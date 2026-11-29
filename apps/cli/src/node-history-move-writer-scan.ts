import { execFile } from "node:child_process";
import { lstat, readdir, readFile, readlink, realpath } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, resolve } from "node:path";
import { promisify } from "node:util";

import { STORE_MOVE_MARKER_NAME } from "@lervo/project-storage";
import { terminalHookRuntimeStorePath } from "@lervo/repository-knowledge";

import { currentTerminalContextRuntime } from "./terminal-context-supervisor.js";
import {
  classifyEventWriters,
  cliVersionOf,
  descendantsOf,
  parseProcessTable,
  within,
  type ClassifiedWriter,
  type EventWriterKind,
  type HostProcess,
} from "./node-history-move-writers.js";

const run = promisify(execFile);

/** A process, or a pointer new processes start from, whose code does not honor the marker. */
export interface StaleEventWriter {
  /** Null for a pointer: the host's current hook runtime or the `lervo` on PATH. */
  pid: number | null;
  kind: EventWriterKind;
  cliVersion: string | null;
  /** `missing`: the code it runs has no marker gate. `unknown`: that code could not be found. */
  markerSupport: "missing" | "unknown";
}

export type StaleEventWriterScan =
  { status: "read"; stale: StaleEventWriter[] } | { status: "unreadable" };

export interface StaleEventWriterScanPorts {
  listProcesses(): Promise<HostProcess[]>;
  processCwd(pid: number): Promise<string | null>;
  /** The host's current hook runtime entry, or null when it has none. */
  hookRuntimeEntry(): Promise<string | null>;
  /** The `lervo` a new shell command would run, or null when PATH has none. */
  cliOnPath(): Promise<string | null>;
}

async function listProcesses(): Promise<HostProcess[]> {
  if (process.platform === "win32") throw new Error("The process table is not read on Windows.");
  const { stdout } = await run("ps", ["-A", "-o", "pid=,ppid=,lstart=,args="], {
    env: { ...process.env, LC_ALL: "C" },
    maxBuffer: 32 * 1024 * 1024,
  });
  const processes = parseProcessTable(stdout);
  if (processes.length === 0) throw new Error("The process table was empty.");
  return processes;
}

async function processCwd(pid: number): Promise<string | null> {
  try {
    if (process.platform === "linux") return await readlink(`/proc/${pid}/cwd`);
    const { stdout } = await run("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"]);
    return (
      stdout
        .split("\n")
        .find((line) => line.startsWith("n"))
        ?.slice(1) ?? null
    );
  } catch {
    return null;
  }
}

async function cliOnPath(): Promise<string | null> {
  for (const directory of (process.env.PATH ?? "").split(delimiter).filter(isAbsolute)) {
    const candidate = resolve(directory, "lervo");
    if ((await lstat(candidate).catch(() => null)) !== null) return candidate;
  }
  return null;
}

export const hostStaleEventWriterPorts: StaleEventWriterScanPorts = {
  listProcesses,
  processCwd,
  hookRuntimeEntry: async () =>
    (await currentTerminalContextRuntime(terminalHookRuntimeStorePath()))?.entry ?? null,
  cliOnPath,
};

/**
 * The file a process loaded at `startedAt`, or null when that cannot be known: the path does not
 * exist, or a symbolic link on it changed after the process started, so it may have loaded other
 * code than the link names now.
 */
async function loadedEntry(path: string, startedAt: number): Promise<string | null> {
  let prefix = "/";
  for (const part of path.split("/").filter(Boolean)) {
    prefix = resolve(prefix, part);
    const metadata = await lstat(prefix).catch(() => null);
    if (metadata === null) return null;
    // `ps` reports start times to the second, so only a change in a later second is ambiguous.
    if (metadata.isSymbolicLink() && metadata.mtimeMs >= startedAt + 1_000) return null;
  }
  return realpath(path).catch(() => null);
}

/**
 * Whether the code beside an entry names the ADR-0680 marker. Every Lervo bundle that writes
 * events includes the gate, and the gate names the marker file, so a bundle directory without that
 * name predates the gate. The terminal context supervisor detects its server mode the same way.
 */
async function supportsMarker(entry: string, cache: Map<string, boolean>): Promise<boolean> {
  const directory = dirname(entry);
  const known = cache.get(directory);
  if (known !== undefined) return known;
  let found = false;
  for (const name of await readdir(directory).catch(() => [] as string[])) {
    if (!/\.(?:m?js|cjs)$/u.test(name) && resolve(directory, name) !== entry) continue;
    const bytes = await readFile(resolve(directory, name), "utf8").catch(() => "");
    if (bytes.includes(STORE_MOVE_MARKER_NAME)) {
      found = true;
      break;
    }
  }
  cache.set(directory, found);
  return found;
}

async function firstLoaded(writer: ClassifiedWriter): Promise<string | null> {
  for (const candidate of writer.entries) {
    const entry = await loadedEntry(candidate, writer.process.startedAt);
    if (entry !== null) return entry;
  }
  return null;
}

/** The root a scoped writer writes, or null when it cannot be read (the writer then counts). */
async function writerRoot(
  writer: ClassifiedWriter,
  ports: StaleEventWriterScanPorts,
): Promise<string | null> {
  const { scope } = writer;
  if (scope.kind === "cwd") {
    const cwd = await ports.processCwd(writer.process.pid);
    return cwd === null ? null : realpath(cwd).catch(() => cwd);
  }
  if (scope.kind === "root")
    return scope.candidates[0] === undefined
      ? null
      : realpath(scope.candidates[0]).catch(() => scope.candidates[0]!);
  if (scope.kind === "config") {
    const config = scope.candidates[0];
    if (config === undefined) return null;
    try {
      const root = (JSON.parse(await readFile(config, "utf8")) as { repositoryRoot?: unknown })
        .repositoryRoot;
      return typeof root === "string" ? realpath(resolve(dirname(config), root)) : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * ADR-0680: every live process that could write `roots` and runs code without the marker gate,
 * plus the two pointers new processes start from. `exclude` names a Node configuration whose
 * process and descendants a move stops itself before it writes a marker.
 */
export async function scanStaleEventWriters(input: {
  roots: readonly string[];
  exclude?: { nodeConfigPath: string };
  ports?: Partial<StaleEventWriterScanPorts>;
}): Promise<StaleEventWriterScan> {
  const ports = { ...hostStaleEventWriterPorts, ...input.ports };
  let processes: HostProcess[];
  try {
    processes = await ports.listProcesses();
  } catch {
    return { status: "unreadable" };
  }
  const writers = classifyEventWriters(processes);
  const excluded = new Set<number>();
  if (input.exclude !== undefined)
    for (const writer of writers)
      if (
        writer.kind === "node" &&
        writer.scope.kind === "config" &&
        writer.scope.candidates[0] === input.exclude.nodeConfigPath
      )
        for (const pid of descendantsOf(processes, writer.process.pid)) excluded.add(pid);
  const cache = new Map<string, boolean>();
  const stale: StaleEventWriter[] = [];
  for (const writer of writers) {
    if (excluded.has(writer.process.pid) || writer.process.pid === process.pid) continue;
    if (writer.scope.kind !== "host") {
      const root = await writerRoot(writer, ports);
      if (root !== null && !input.roots.some((candidate) => within(root, candidate))) continue;
    }
    const entry = await firstLoaded(writer);
    const supported = entry !== null && (await supportsMarker(entry, cache));
    if (!supported)
      stale.push({
        pid: writer.process.pid,
        kind: writer.kind,
        cliVersion: cliVersionOf(entry ?? writer.entries.at(-1) ?? ""),
        markerSupport: entry === null ? "unknown" : "missing",
      });
  }
  for (const [kind, pointer] of [
    ["terminal_hook_runtime", await ports.hookRuntimeEntry()],
    ["cli_on_path", await ports.cliOnPath()],
  ] as const) {
    if (pointer === null) continue;
    const entry = await realpath(pointer).catch(() => null);
    if (entry !== null && (await supportsMarker(entry, cache))) continue;
    stale.push({
      pid: null,
      kind,
      cliVersion: cliVersionOf(entry ?? pointer),
      markerSupport: entry === null ? "unknown" : "missing",
    });
  }
  return { status: "read", stale };
}

export type ScanStaleEventWriters = typeof scanStaleEventWriters;

/** What each kind's operator does to put it on the installed release. */
const RESTART: Record<EventWriterKind, string> = {
  application_serve: "quit and reopen the Lervo app",
  knowledge_host: "restart the knowledge host service",
  host_follower: "let the follower finish its pass on the new release",
  terminal_context_server: "the follower replaces it once the new hook runtime is installed",
  repository_replica: "restart the repository replica service",
  node_runtime: "restart that Node",
  node: "restart that Node through `lervo upgrade` in its checkout",
  node_knowledge_worker: "it ends with its Node",
  terminal_hook: "let the hook finish",
  cli: "let the command finish",
  terminal_hook_runtime: "install the release, which publishes the new hook runtime",
  cli_on_path: "install the release, which points `lervo` at it",
};

/**
 * The one refusal a scan means, shared by plan and the in-fence recheck: an unreadable process
 * table, or a writer whose code ignores the marker. Each writer is reported by pid, kind, and CLI
 * version only; command lines and paths never leave the scan.
 */
export function staleWriterRefusal(
  scan: StaleEventWriterScan,
): { code: string; message: string } | null {
  if (scan.status === "unreadable")
    return {
      code: "node_history_move_writers_unreadable",
      message:
        "This host's process table could not be read, so no Lervo process that ignores the history-move marker can be ruled out.",
    };
  if (scan.stale.length === 0) return null;
  const listed = scan.stale.map(
    (writer) =>
      `${writer.kind} ${writer.pid === null ? "(pointer)" : `pid ${writer.pid}`} ${writer.cliVersion ?? "unknown version"} (${writer.markerSupport}): ${RESTART[writer.kind]}`,
  );
  return {
    code: "node_history_move_stale_writer_running",
    message: `These Lervo processes run code from before the history-move marker and could write either checkout during the move: ${listed.join("; ")}. Put each on the installed release, then plan again.`,
  };
}
