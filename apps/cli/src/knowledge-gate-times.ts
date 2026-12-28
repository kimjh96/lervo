// Where one Git hook gate's time went (git-hook-gate-times.md). The hook waits two seconds for the
// gate, and a check that comes late says only that it did, not what it waited for. So each gate a
// hook runs leaves one line with when it reached each stage and the CPU time it had used by then:
// a stage whose time grew and whose CPU did not was waiting. The line is written after the check
// is decided and recorded, to a file of its UTC day under the Lervo home; an event could not say
// it, since a gate that waits for the store's writer would wait to say so.
import { fstatSync } from "node:fs";
import { appendFile, mkdir, readdir, rm, stat } from "node:fs/promises";
import { resolve } from "node:path";

import type { KnowledgeGateAction } from "./knowledge-action-gate.js";
import type { CheckClaim } from "./knowledge-late-check.js";
import { utcDayOf } from "./terminal-hook-times-file.js";

/** The directory, in the terminal runtime store, that holds one file per UTC day. */
export const KNOWLEDGE_GATE_TIMES_DIRECTORY = "gate-times";

const GATE_TIMES_UNWRITTEN = "knowledge_gate_times_unwritten";

/** What the gate says when its line could not be kept; `kind` names the failure. */
export const gateTimesUnwritten = (kind: string): string =>
  `${GATE_TIMES_UNWRITTEN} (${kind}): Lervo could not keep where this check's time went. The check itself stands, and the next gate tries again.\n`;

/** How many UTC days of files stay, today included. */
const KNOWLEDGE_GATE_TIMES_DAYS = 14;
const DAY_MILLISECONDS = 86_400_000;
const FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/u;
const SCHEMA_VERSION = 1;

/**
 * What a gate reaches, in order:
 * - `loaded`: its modules are loaded.
 * - `entered`: the CLI's own start is done and the gate's code runs.
 * - `rule_change_checked`: Git said whether the commit changes an owner rule; a push has none.
 * - `roots_resolved`: the checkout's roots are known.
 * - `store_opened`: the knowledge store is open.
 * - `rules_read`: the ledger is read into the rules in force.
 * - `decided`: the gate settles its claim, with a decision or with a check that failed.
 * - `recorded`: the store or the checkout's marker holds the check's record.
 * - `finished`: the gate's work is over, whether or not it could record the check.
 */
type KnowledgeGateStage =
  | "loaded"
  | "entered"
  | "rule_change_checked"
  | "roots_resolved"
  | "store_opened"
  | "rules_read"
  | "decided"
  | "recorded"
  | "finished";

/** The time since the gate's process started and the CPU time it had used, in milliseconds. */
export interface GateProcessTimes {
  readonly ms: number;
  readonly cpuMs: number;
}

type GateStages = Partial<Record<KnowledgeGateStage, GateProcessTimes>>;

/** One gate's line. A stage it never reached is absent, and what could not be read is null. */
interface KnowledgeGateTimesLine {
  readonly schemaVersion: typeof SCHEMA_VERSION;
  /** The check's ID, which its `knowledge.action.checked` event also carries (ADR-0855). */
  readonly checkId: string;
  readonly action: KnowledgeGateAction;
  /** When the gate's process started. */
  readonly startedAt: string;
  /** From the hook's launch of the gate to its process's start: the wait before any of its code. */
  readonly launchToStartMs: number | null;
  /** The host's one-minute load average per logical core as the line was written. */
  readonly loadPerCore: number;
  readonly stages: Readonly<GateStages>;
}

export interface KnowledgeGateTimes {
  /** Names the check a hook asked for; a gate without one leaves no line. */
  check(id: string, action: KnowledgeGateAction): void;
  /** Marks `stage` as reached now; only the first call for a stage counts. */
  reached(stage: KnowledgeGateStage): void;
  /** Appends the check's line, and removes the days past the kept ones at a day's first line. */
  write(): Promise<void>;
}

export function knowledgeGateTimes(ports: {
  directory: string;
  /** When the process started, in milliseconds since the epoch. */
  startedAt: number;
  /** When the hook launched the gate, in milliseconds since the epoch, or null when unknown. */
  launchedAt: number | null;
  /** The process's times as its modules finished loading. */
  loaded: GateProcessTimes;
  /** The process's times now. */
  processTimes: () => GateProcessTimes;
  loadPerCore: () => number;
}): KnowledgeGateTimes {
  const stages: GateStages = { loaded: rounded(ports.loaded) };
  let checked: { checkId: string; action: KnowledgeGateAction } | undefined;
  return {
    check(checkId, action) {
      checked = { checkId, action };
    },
    reached(stage) {
      stages[stage] ??= rounded(ports.processTimes());
    },
    async write() {
      if (checked === undefined) return;
      const line: KnowledgeGateTimesLine = {
        schemaVersion: SCHEMA_VERSION,
        ...checked,
        startedAt: new Date(ports.startedAt).toISOString(),
        launchToStartMs: launchToStart(ports.launchedAt, ports.startedAt),
        loadPerCore: Math.round(ports.loadPerCore() * 100) / 100,
        stages,
      };
      await mkdir(ports.directory, { recursive: true, mode: 0o700 });
      const day = utcDayOf(ports.startedAt);
      const path = resolve(ports.directory, `${day}.jsonl`);
      // One append per gate, so gates that end together never cut each other's line. The line break
      // comes first: a disk that filled can leave an earlier line cut, and this one stays apart.
      const text = `\n${JSON.stringify(line)}`;
      await appendFile(path, text, { mode: 0o600 });
      if ((await stat(path)).size === Buffer.byteLength(text))
        await removeOldDays(ports.directory, ports.startedAt);
    },
  };
}

const rounded = ({ ms, cpuMs }: GateProcessTimes): GateProcessTimes => ({
  ms: Math.round(ms),
  cpuMs: Math.round(cpuMs),
});

/** A launch after the start is no launch time: something else wrote to the file it is read from. */
function launchToStart(launchedAt: number | null, startedAt: number): number | null {
  return launchedAt === null || launchedAt > startedAt ? null : Math.round(startedAt - launchedAt);
}

async function removeOldDays(directory: string, now: number): Promise<void> {
  const oldest = utcDayOf(now - (KNOWLEDGE_GATE_TIMES_DAYS - 1) * DAY_MILLISECONDS);
  for (const name of await readdir(directory)) {
    const day = FILE.exec(name)?.[1];
    if (day !== undefined && day < oldest) await rm(resolve(directory, name), { force: true });
  }
}

/**
 * When the hook launched this gate: its shell opens a new file for the gate's output right before
 * it starts the gate, and nothing writes there earlier, so the file's modification time is that
 * moment. Read it before the gate writes anything. Null when the output is not a file.
 */
export function gateLaunchedAt(outputDescriptor: number): number | null {
  try {
    const output = fstatSync(outputDescriptor);
    return output.isFile() ? output.mtimeMs : null;
  } catch {
    return null;
  }
}

/** `claim`, whose first settlement marks the gate as decided. */
export function timedClaim(claim: CheckClaim, times: KnowledgeGateTimes | undefined): CheckClaim {
  return {
    ...claim,
    settle: (decision) => {
      times?.reached("decided");
      return claim.settle(decision);
    },
  };
}
