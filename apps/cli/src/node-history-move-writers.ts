/**
 * ADR-0680: which live processes could write a project's event store, read from the host's
 * process table. Pure: parsing and classification only. A process's command line is used here to
 * classify it and is never reported; a report carries the pid, the kind, and the CLI version.
 */

import { processStart } from "./host-process-start.js";
import { TERMINAL_CONTEXT_SERVER_MODE } from "./terminal-context-request.js";

export interface HostProcess {
  pid: number;
  ppid: number;
  /** Start time in epoch milliseconds. */
  startedAt: number;
  /** The space-joined command line; paths in it may themselves contain spaces. */
  args: string;
}

/**
 * Host-wide kinds serve every repository. The others are scoped to one root: a Node's configured
 * root, a knowledge worker's `--root`, or the working directory of a CLI or hook process.
 */
export type EventWriterKind =
  | "application_serve"
  | "knowledge_host"
  | "host_follower"
  | "terminal_context_server"
  | "repository_replica"
  | "node_runtime"
  | "node"
  | "node_knowledge_worker"
  | "terminal_hook"
  | "cli"
  | "terminal_hook_runtime"
  | "cli_on_path";

export interface ClassifiedWriter {
  process: HostProcess;
  kind: EventWriterKind;
  /** Candidate script paths, longest first; the caller keeps the first that exists. */
  entries: string[];
  /** `cwd`, a path to a Node configuration, a root, or nothing for a host-wide kind. */
  scope:
    | { kind: "host" }
    | { kind: "cwd" }
    | { kind: "config"; candidates: string[] }
    | { kind: "root"; candidates: string[] };
}

/** The writer bundles a Lervo process can run, by the file name that ends their path. */
const ENTRY = /\/(?:dist\/bin\.js|bin\/lervo|node-runtime\.js|runtime-v2\.mjs)(?= |$)/gu;

const LSTART = /^\s*(\d+)\s+(\d+)\s+(\w{3} \w{3}\s+\d{1,2} \d\d:\d\d:\d\d \d{4})\s+(.*)$/u;

/**
 * `ps -A -o pid=,ppid=,lstart=,args=` under the environment of a process start; lines that do not
 * parse are dropped.
 */
export function parseProcessTable(output: string): HostProcess[] {
  const processes: HostProcess[] = [];
  for (const line of output.split("\n")) {
    const match = LSTART.exec(line);
    if (match === null) continue;
    const startedAt = processStart(match[3]!);
    if (startedAt === null) continue;
    processes.push({ pid: Number(match[1]), ppid: Number(match[2]), startedAt, args: match[4]! });
  }
  return processes;
}

/**
 * Every path an entry match could start at: each `/` at the line start or after a space. Paths
 * may contain spaces, so the caller tries them in order and keeps the first that exists.
 */
function pathCandidates(args: string, end: number): string[] {
  const candidates: string[] = [];
  for (let index = 0; index < end; index += 1)
    if (args[index] === "/" && (index === 0 || args[index - 1] === " "))
      candidates.push(args.slice(index, end));
  return candidates;
}

/** The value of `--option` up to the next ` --` or the end, with every possible start. */
function optionCandidates(rest: string, option: string): string[] {
  const at = rest.indexOf(`${option} `);
  if (at === -1) return [];
  const value = rest.slice(at + option.length + 1);
  const next = value.indexOf(" --");
  return [next === -1 ? value.trim() : value.slice(0, next).trim()];
}

function kindOf(entry: string, rest: string): Pick<ClassifiedWriter, "kind" | "scope"> {
  const command = rest.trimStart();
  if (entry.endsWith("/runtime-v2.mjs"))
    return command.startsWith(TERMINAL_CONTEXT_SERVER_MODE)
      ? { kind: "terminal_context_server", scope: { kind: "host" } }
      : { kind: "terminal_hook", scope: { kind: "cwd" } };
  if (entry.endsWith("/node-runtime.js")) {
    if (command.startsWith("repository-replica"))
      return { kind: "repository_replica", scope: { kind: "host" } };
    if (command.startsWith("knowledge-worker"))
      return {
        kind: "node_knowledge_worker",
        scope: { kind: "root", candidates: optionCandidates(command, "--root") },
      };
    if (command.startsWith("--config"))
      return {
        kind: "node",
        scope: { kind: "config", candidates: optionCandidates(command, "--config") },
      };
    return { kind: "node_runtime", scope: { kind: "host" } };
  }
  if (command.startsWith("application serve"))
    return { kind: "application_serve", scope: { kind: "host" } };
  if (command.startsWith("knowledge worker") && / --host(?= |$)/u.test(command))
    return { kind: "knowledge_host", scope: { kind: "host" } };
  if (command.startsWith("host upgrade") && / --follow(?= |$)/u.test(command))
    return { kind: "host_follower", scope: { kind: "host" } };
  return { kind: "cli", scope: { kind: "cwd" } };
}

/** The Lervo processes in a table, with what they run and which root they write. */
export function classifyEventWriters(processes: readonly HostProcess[]): ClassifiedWriter[] {
  const writers: ClassifiedWriter[] = [];
  for (const process of processes) {
    const match = [...process.args.matchAll(ENTRY)][0];
    if (match === undefined) continue;
    const end = match.index + match[0].length;
    const entry = process.args.slice(0, end);
    // A checkout's generated launcher only starts the host's current hook runtime, which is
    // checked as a pointer, and the hooks it starts are processes of their own.
    if (entry.endsWith("/.lervo/generated/terminal-hooks/runtime-v2.mjs")) continue;
    const rest = process.args.slice(end);
    writers.push({ process, entries: pathCandidates(process.args, end), ...kindOf(entry, rest) });
  }
  return writers;
}

/** A process and every process it started, transitively. */
export function descendantsOf(processes: readonly HostProcess[], pid: number): Set<number> {
  const found = new Set([pid]);
  for (let grew = true; grew;) {
    grew = false;
    for (const process of processes)
      if (found.has(process.ppid) && !found.has(process.pid)) {
        found.add(process.pid);
        grew = true;
      }
  }
  return found;
}

/** The CLI version an install path names, as `installs/<version>-<build>/`. */
export function cliVersionOf(path: string): string | null {
  return /\/installs\/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)-[a-f0-9]{6,}\//u.exec(path)?.[1] ?? null;
}

/** Whether `path` is `root` or inside it. */
export function within(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}
