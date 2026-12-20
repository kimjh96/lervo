// ADR-0851: `lervo work installed` runs this installed release of the CLI with the arguments after
// `--`, as the person or agent would, and records the run as evidence for a piece of work: its
// release, the revision it was built from, and how it ended. The program's own output is passed
// through unchanged. A CLI that is not an installed release runs nothing, since its run would be no
// evidence of the installed product.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

import { CommandFailure } from "./command-error-output.js";
import { installedCliIdentity, type InstalledCliReading } from "./installed-cli-identity.js";
import { installedRunEvidence } from "./work-installed-reader.js";
import { recordInstalledRun, type InstalledRun } from "./work-installed-runs.js";
import { readCliPackageVersion } from "./version-command.js";

/** The command words a run keeps: lowercase words, as `knowledge query`, never a value. */
const COMMAND_WORD = /^[a-z][a-z0-9-]*$/u;
const MAXIMUM_COMMAND_WORDS = 3;

/** The work a run is evidence for, who ran it, and the arguments it runs the CLI with. */
export interface InstalledWorkInput {
  readonly root: string;
  readonly agentId: string;
  readonly itemId: string;
  readonly checkId: string;
  readonly program: readonly string[];
}

/** How the run ended: its exit code, or the signal that ended it. */
export interface InstalledRunEnd {
  readonly exitCode: number | null;
  readonly signal: string | null;
}

/** What the command reads and runs, replaceable in tests. */
export interface InstalledWorkPorts {
  identity(): Promise<InstalledCliReading>;
  run(program: readonly string[]): Promise<InstalledRunEnd>;
  record(root: string, run: InstalledRun): Promise<void>;
  now(): Date;
}

/** The leading lowercase words of the arguments, up to three, stopping at the first other one. */
export function commandWordsOf(program: readonly string[]): string[] {
  const words: string[] = [];
  for (const word of program) {
    if (words.length === MAXIMUM_COMMAND_WORDS || !COMMAND_WORD.test(word)) break;
    words.push(word);
  }
  return words;
}

/** Runs the installed CLI and records the run; the answer says what was recorded. */
export async function runInstalledWork(
  input: InstalledWorkInput,
  ports: InstalledWorkPorts,
): Promise<{ readonly run: InstalledRun; readonly text: string }> {
  const reading = await ports.identity();
  if (!reading.installed)
    throw new CommandFailure(
      "work_installed_unknown",
      `This lervo is not an installed release (${reading.reason}), so its run would be no evidence of the installed product. Run the installed lervo.`,
    );
  const started = ports.now();
  const end = await ports.run(input.program);
  const run: InstalledRun = {
    at: started.toISOString(),
    itemId: input.itemId,
    checkId: input.checkId,
    agentId: input.agentId,
    product: "cli",
    ...reading.identity,
    command: commandWordsOf(input.program),
    argumentsDigest: createHash("sha256").update(JSON.stringify(input.program)).digest("hex"),
    exitCode: end.exitCode,
    signal: end.signal,
    durationMs: Math.max(0, ports.now().getTime() - started.getTime()),
  };
  const { said, ref } = installedRunEvidence(run);
  try {
    await ports.record(input.root, run);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new CommandFailure(
      "work_installed_unrecorded",
      `${said}, but the run was not recorded for ${input.itemId}: ${detail}`,
    );
  }
  return {
    run,
    text: `Recorded for ${input.checkId} of ${input.itemId}: ${said} (${ref}).\n`,
  };
}

/** The ports of this process: the CLI's own entry, run with the caller's directory and environment. */
export function installedWorkPorts(
  cwd: string,
  environment: NodeJS.ProcessEnv,
): InstalledWorkPorts {
  const entry = process.env.LERVO_CLI_ENTRY ?? process.argv[1];
  return {
    identity: async () =>
      entry === undefined
        ? { installed: false, reason: "the running CLI names no entry" }
        : installedCliIdentity(entry, readCliPackageVersion()),
    run: (program) =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [entry!, ...program], {
          cwd,
          env: environment,
          stdio: "inherit",
        });
        child.once("error", reject);
        child.once("close", (exitCode, signal) => resolve({ exitCode, signal }));
      }),
    record: recordInstalledRun,
    now: () => new Date(),
  };
}
