// ADR-0950: keeps every repository's work ledger fold with a release's own code before that release
// runs. A kept fold is reused only by the code that made it, so without this the core restarts on
// the new release with none and folds each repository's whole history while turn ends wait for it.
import { resolve } from "node:path";

import { execFile } from "@lervo/bounded-process";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
  readRepositoryHold,
} from "@lervo/repository-registry";

import { retentionDetail } from "./host-retention-report.js";
import { STARTUP_EFFECTS_VARIABLE } from "./startup-effects.js";
import type { CliIo } from "./types.js";
import { keepRepositoryLedgerFold, type LedgerFoldOutcome } from "./upgrade-work-ledger-stage.js";

/** `lervo host` arguments that keep one repository's fold; the running release calls them. */
export const KEEP_LEDGER_FOLD_ACTION = "keep-ledger-fold";

/** Bounds all repositories of one activation, so a slow store cannot hold a release back longer. */
const FOLD_TIME_LIMIT_MS = 5 * 60_000;
const MAXIMUM_OUTPUT_BYTES = 64 * 1024;

export type HostLedgerFold = { repositoryRoot: string } & LedgerFoldOutcome;

/** What was kept for each registered repository, or why no repository was tried. */
export type HostLedgerFoldReport =
  | { status: "ran"; repositories: HostLedgerFold[] }
  | { status: "skipped"; reason: "repositories_unreadable"; detail: string };

/** Keeps the folds with the CLI installed at `packageRoot`; never throws. */
export type KeepHostLedgerFolds = (packageRoot: string) => Promise<HostLedgerFoldReport>;

/** One repository's fold, kept by the CLI at `executable` within `timeoutMilliseconds`. */
type RunLedgerFold = (
  executable: string,
  repositoryRoot: string,
  timeoutMilliseconds: number,
) => Promise<LedgerFoldOutcome>;

export interface HostLedgerFoldPorts {
  listRepositories: () => Promise<string[]>;
  /** ADR-0561: a repository the owner holds is left as it is. */
  repositoryHeld: (repositoryRoot: string) => Promise<boolean>;
  run: RunLedgerFold;
  /** Milliseconds that only go forward. */
  elapsed: () => number;
}

const skipped = (reason: string): LedgerFoldOutcome => ({ fold: "skipped", reason });

/** The outcome a CLI printed, or null when it answered in another form. */
function printedOutcome(stdout: string): LedgerFoldOutcome | null {
  try {
    const { fold, reason } = JSON.parse(stdout) as { fold?: unknown; reason?: unknown };
    if (fold === "kept" || fold === "current" || fold === "no_events") return { fold };
    return fold === "skipped" && typeof reason === "string" ? { fold, reason } : null;
  } catch {
    return null;
  }
}

/** Runs the installed CLI itself: a fold belongs to the bundle file that made it. */
export function installedLedgerFold(environment: NodeJS.ProcessEnv): RunLedgerFold {
  return (executable, repositoryRoot, timeoutMilliseconds) =>
    new Promise((resolvePromise) => {
      execFile(
        process.execPath,
        [executable, "host", KEEP_LEDGER_FOLD_ACTION, repositoryRoot],
        {
          // Outside every checkout, so the command shares no checkout's `.lervo/`.
          cwd: resolve(executable, ".."),
          env: { ...environment, [STARTUP_EFFECTS_VARIABLE]: "skip" },
          encoding: "utf8",
          maxBuffer: MAXIMUM_OUTPUT_BYTES,
          timeout: timeoutMilliseconds,
        },
        (error, stdout) =>
          resolvePromise(
            printedOutcome(stdout) ??
              skipped(
                error?.killed === true
                  ? "work_ledger_fold_time_limit"
                  : "work_ledger_fold_unanswered",
              ),
          ),
      );
    });
}

/** One repository after another, so an activation never folds two stores at once on the host. */
export function keepHostLedgerFolds(ports: HostLedgerFoldPorts): KeepHostLedgerFolds {
  return async (packageRoot) => {
    let roots: string[];
    try {
      roots = await ports.listRepositories();
    } catch (error) {
      return {
        status: "skipped",
        reason: "repositories_unreadable",
        detail: retentionDetail(error),
      };
    }
    const executable = resolve(packageRoot, "dist", "bin.js");
    const started = ports.elapsed();
    const repositories: HostLedgerFold[] = [];
    for (const repositoryRoot of roots) {
      const left = Math.floor(FOLD_TIME_LIMIT_MS - (ports.elapsed() - started));
      repositories.push({
        repositoryRoot,
        ...(await keepOne(ports, executable, repositoryRoot, left)),
      });
    }
    return { status: "ran", repositories };
  };
}

async function keepOne(
  ports: HostLedgerFoldPorts,
  executable: string,
  repositoryRoot: string,
  left: number,
): Promise<LedgerFoldOutcome> {
  if (left <= 0) return skipped("work_ledger_fold_time_limit");
  try {
    if (await ports.repositoryHeld(repositoryRoot)) return skipped("repository_owner_hold");
    return await ports.run(executable, repositoryRoot, left);
  } catch (error) {
    return skipped(`work_ledger_fold_failed:${retentionDetail(error)}`);
  }
}

/** This host's registered repositories, holds, and clock. */
export function hostLedgerFoldPorts(environment: NodeJS.ProcessEnv): HostLedgerFoldPorts {
  return {
    listRepositories: async () =>
      (await listRegisteredRepositories(defaultRepositoryRegistryPath(environment))).map(
        ({ repositoryRoot }) => repositoryRoot,
      ),
    repositoryHeld: async (repositoryRoot) => (await readRepositoryHold(repositoryRoot)) !== null,
    run: installedLedgerFold(environment),
    elapsed: () => performance.now(),
  };
}

/** `lervo host keep-ledger-fold <root>`: run by a host upgrade, not typed, so usage omits it. */
export async function runKeepLedgerFoldCommand(args: string[], io: CliIo): Promise<number> {
  const [repositoryRoot] = args;
  if (repositoryRoot === undefined || args.length !== 1) return 1;
  io.stdout(`${JSON.stringify(await keepRepositoryLedgerFold(repositoryRoot))}\n`);
  return 0;
}

/** The folds that were due and not kept, as lines; nothing when every fold is ready. */
export function ledgerFoldLines(report: HostLedgerFoldReport): string[] {
  if (report.status === "skipped")
    return [`work ledger folds: not kept (${report.reason}: ${report.detail})`];
  return report.repositories.flatMap((entry) =>
    entry.fold === "skipped"
      ? [`work ledger fold of ${entry.repositoryRoot}: not kept (${entry.reason})`]
      : [],
  );
}
