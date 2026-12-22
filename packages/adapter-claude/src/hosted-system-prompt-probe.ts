// ADR-0728: whether the installed Claude Code takes the session block in its system prompt at every
// launch. A resume sends the first launch's system prompt unless `--system-prompt-snapshot off` is
// passed, so the block needs a Claude Code whose `--help` lists that option. The answer is kept
// once per executable and version; an older CLI launches without the block.

import { execFile } from "@lervo/bounded-process";

import { CLAUDE_SESSION_MARKERS } from "./hosted-session.js";

/**
 * Why the probe could not tell: `--help` ran past its deadline, failed, or printed no option list
 * Lervo recognizes. None of them says the CLI is too old.
 */
export type ClaudeSystemPromptProbeFailure = "help_timed_out" | "help_failed" | "help_unrecognized";

/** What the probe found: the version the CLI reports, and whether it takes the snapshot option. */
export interface ClaudeSystemPromptSupport {
  /** The version `--version` reports, such as `2.1.330`, or null when it reports none. */
  readonly version: string | null;
  /** Whether `--help` lists `--system-prompt-snapshot`, or null when the probe could not tell. */
  readonly snapshotOption: boolean | null;
  /** Why the probe could not tell; present exactly when `snapshotOption` is null. */
  readonly failure?: ClaudeSystemPromptProbeFailure;
}

/** Runs the CLI with `arguments` and resolves its standard output, or rejects. */
export type ClaudeCommandRunner = (
  executable: string,
  arguments_: readonly string[],
) => Promise<string>;

const PROBE_TIMEOUT_MS = 5000;
const VERSION = /^\s*(\d+\.\d+\.\d+[^\s]*)/u;

/** The option a resume needs to send the current launch's text (Claude Code 2.1.330 `--help`). */
export const CLAUDE_SNAPSHOT_OPTION = "--system-prompt-snapshot";
/** An option every Claude Code that prints its option list has listed, old or new. */
const KNOWN_OPTION = "--append-system-prompt";

const runClaude: ClaudeCommandRunner = (executable, arguments_) =>
  new Promise((done, fail) => {
    const environment = { ...process.env };
    // A probe from inside a Claude Code session must not take itself for that session's child.
    for (const name of CLAUDE_SESSION_MARKERS) delete environment[name];
    execFile(
      executable,
      [...arguments_],
      { timeout: PROBE_TIMEOUT_MS, maxBuffer: 1024 * 1024, env: environment },
      (error, stdout) => (error === null ? done(stdout) : fail(error)),
    );
  });

const answers = new Map<string, boolean>();

/**
 * Whether `executable` takes the session block, checked once per executable and version. The
 * version is read at each call, which is quick, so an upgrade is probed again. A help text that
 * cannot be read, or lists no option Lervo recognizes, tells nothing: the answer says why, is not
 * kept, and the next launch asks again.
 */
export async function probeClaudeSystemPromptSupport(
  executable: string,
  run: ClaudeCommandRunner = runClaude,
): Promise<ClaudeSystemPromptSupport> {
  const version = await run(executable, ["--version"]).then(
    (output) => VERSION.exec(output)?.[1] ?? null,
    () => null,
  );
  const key = `${executable}\u0000${version ?? ""}`;
  const known = version === null ? undefined : answers.get(key);
  if (known !== undefined) return { version, snapshotOption: known };
  const help = await run(executable, ["--help"]).then(
    (output) => ({ output }),
    (error: unknown) => ({ failure: helpFailure(error) }),
  );
  if ("failure" in help) return { version, snapshotOption: null, failure: help.failure };
  if (!help.output.includes(KNOWN_OPTION))
    return { version, snapshotOption: null, failure: "help_unrecognized" };
  const snapshotOption = help.output.includes(CLAUDE_SNAPSHOT_OPTION);
  if (version !== null) answers.set(key, snapshotOption);
  return { version, snapshotOption };
}

function helpFailure(error: unknown): ClaudeSystemPromptProbeFailure {
  const killed = (error as { killed?: unknown } | null)?.killed === true;
  return killed ? "help_timed_out" : "help_failed";
}

/** Forgets every kept answer; tests use it. */
export function forgetClaudeSystemPromptSupport(): void {
  answers.clear();
}
