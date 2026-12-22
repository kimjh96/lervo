// Git's ignored paths for a snapshot, and why they could not be established (pli_5b554789).
import { gitTimeout } from "./repository-snapshot-git.js";
import { runSnapshotGit } from "./repository-snapshot-git-run.js";

/** The Git process an ignored-path miss happened in. */
type IgnoredPathsGitCommand = "work_tree_probe" | "ignored_listing";

/**
 * Why Git's ignored paths could not be established (pli_5b554789). Each cause stays apart, so a
 * failure line can tell a slow Git from a failing one; Git's own error text never enters it
 * (ADR-0465), only its exit code, signal, and how much it wrote to stderr.
 */
type IgnoredPathsMiss =
  | {
      cause: "timed_out";
      command: IgnoredPathsGitCommand;
      limitMs: number;
      /** Whether the snapshot's remaining deadline, not Git's own limit, set `limitMs`. */
      limitedBy: "git_limit" | "deadline";
    }
  | { cause: "output_over_bound"; command: IgnoredPathsGitCommand; limitBytes: number }
  | { cause: "unstartable"; command: IgnoredPathsGitCommand; code: string }
  | {
      cause: "git_failed";
      command: IgnoredPathsGitCommand;
      exitCode: number | null;
      signal: string | null;
      stderrBytes: number;
    }
  /** Git exited 0, but with neither `true` nor `false`, so it said nothing about the root. */
  | { cause: "unexpected_answer"; command: "work_tree_probe"; stdoutBytes: number }
  /** Git answered `false`. */
  | { cause: "not_a_work_tree" };

export type RepositorySnapshotIgnoredPaths =
  | { status: "available"; paths: ReadonlySet<string> }
  | { status: "unavailable"; miss: IgnoredPathsMiss };

/** Git's own limits on the ignored-path listing and the work-tree probe before it. */
const LISTING_LIMIT_MS = 10_000;
const LISTING_LIMIT_BYTES = 64 * 1024 * 1024;
const PROBE_LIMIT_MS = 5_000;
const PROBE_LIMIT_BYTES = 4096;

interface GitLimit {
  ms: number;
  bytes: number;
  by: "git_limit" | "deadline";
}

function gitLimit(maximumMs: number, bytes: number, deadlineMs?: number): GitLimit {
  const ms = gitTimeout(maximumMs, deadlineMs);
  return { ms, bytes, by: ms < maximumMs ? "deadline" : "git_limit" };
}

/** A Node system error code such as `ENOENT` or `EAGAIN`, never free text. */
const SYSTEM_CODE = /^E[A-Z0-9]{1,30}$/u;

/** What a rejected Git run says about why Git gave no answer. */
function gitMiss(
  error: unknown,
  command: IgnoredPathsGitCommand,
  limit: GitLimit,
): IgnoredPathsMiss {
  const failure = (error ?? {}) as {
    code?: unknown;
    killed?: unknown;
    signal?: unknown;
    stderr?: unknown;
  };
  // Node kills a child whose output passes maxBuffer too, so this comes before the timeout.
  if (failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
    return { cause: "output_over_bound", command, limitBytes: limit.bytes };
  // A Git that ended with its own exit code before the stop reached it was not timed out.
  if (failure.killed === true && typeof failure.code !== "number")
    return { cause: "timed_out", command, limitMs: limit.ms, limitedBy: limit.by };
  if (typeof failure.code === "string")
    return {
      cause: "unstartable",
      command,
      code: SYSTEM_CODE.test(failure.code) ? failure.code : "unknown",
    };
  return {
    cause: "git_failed",
    command,
    exitCode: typeof failure.code === "number" ? failure.code : null,
    signal: typeof failure.signal === "string" ? failure.signal : null,
    stderrBytes: typeof failure.stderr === "string" ? Buffer.byteLength(failure.stderr) : 0,
  };
}

function outsideRepository(error: unknown): boolean {
  const failure = error as { code?: unknown; stderr?: unknown } | null;
  return (
    failure?.code === 128 &&
    typeof failure.stderr === "string" &&
    /^fatal: not a git repository \(or any of the parent directories\): \.git\r?\n?$/u.test(
      failure.stderr,
    )
  );
}

const GIT_COMMANDS: Record<IgnoredPathsGitCommand, string> = {
  work_tree_probe: "git rev-parse --is-inside-work-tree",
  ignored_listing: "git ls-files --others --ignored",
};

/** Why Git gave no ignored paths, in Lervo's words; Git's own text stays out (ADR-0465). */
export function ignoredPathsMissSentence(miss: IgnoredPathsMiss): string {
  if (miss.cause === "not_a_work_tree")
    return "Git reads the root as outside a work tree, such as a Git directory or a bare repository";
  const command = GIT_COMMANDS[miss.command];
  switch (miss.cause) {
    case "timed_out":
      return miss.limitedBy === "deadline"
        ? `${command} was stopped when the snapshot deadline ran out, after ${miss.limitMs} ms`
        : `${command} was stopped at its own ${miss.limitMs} ms limit`;
    case "output_over_bound":
      return `${command} wrote more than its ${miss.limitBytes} byte bound`;
    case "unstartable":
      return `${command} could not start (${miss.code})`;
    case "unexpected_answer":
      return `${command} exited with 0 but answered neither true nor false (${miss.stdoutBytes} bytes)`;
    case "git_failed": {
      const end =
        miss.exitCode !== null
          ? `exited with ${miss.exitCode}`
          : `was ended by ${miss.signal ?? "an unknown signal"}`;
      return `${command} ${end} and wrote ${miss.stderrBytes} bytes to stderr`;
    }
  }
}

/**
 * Untracked paths Git ignores through `.gitignore`, `info/exclude`, and `core.excludesFile`.
 * Fully ignored directories end with `/`, so capture skips them without descending. Tracked
 * files stay in the snapshot. Outside a Git repository, a successful worktree probe establishes that nothing is ignored.
 */
export async function repositorySnapshotGitIgnoredPaths(
  root: string,
  deadlineMs?: number,
): Promise<RepositorySnapshotIgnoredPaths> {
  // Both start at once: the listing is only used once the probe confirmed a work tree, and a
  // listing that fails outside one is ignored. Sequential, the probe added its whole run time.
  // A listing whose result will not be used is stopped, so it never outlives the snapshot.
  const unused = new AbortController();
  const listingLimit = gitLimit(LISTING_LIMIT_MS, LISTING_LIMIT_BYTES, deadlineMs);
  const listing = runSnapshotGit(
    ["-C", root, "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"],
    { limitMs: listingLimit.ms, maxBuffer: listingLimit.bytes, signal: unused.signal },
  );
  listing.catch(() => undefined);
  const probeLimit = gitLimit(PROBE_LIMIT_MS, PROBE_LIMIT_BYTES, deadlineMs);
  let inside: string;
  try {
    // A plain directory is supported, but an unreadable Git repository must not look empty.
    const probe = await runSnapshotGit(["-C", root, "rev-parse", "--is-inside-work-tree"], {
      limitMs: probeLimit.ms,
      maxBuffer: probeLimit.bytes,
      env: { ...process.env, LC_ALL: "C" },
    });
    inside = probe.trim();
  } catch (error) {
    unused.abort();
    if (outsideRepository(error)) return { status: "available", paths: new Set() };
    return { status: "unavailable", miss: gitMiss(error, "work_tree_probe", probeLimit) };
  }
  if (inside !== "true") {
    unused.abort();
    if (inside === "false") return { status: "unavailable", miss: { cause: "not_a_work_tree" } };
    const stdoutBytes = Buffer.byteLength(inside);
    return {
      status: "unavailable",
      miss: { cause: "unexpected_answer", command: "work_tree_probe", stdoutBytes },
    };
  }
  try {
    const stdout = await listing;
    return {
      status: "available",
      paths: new Set(stdout.split("\0").filter((path) => path.length > 0)),
    };
  } catch (error) {
    return { status: "unavailable", miss: gitMiss(error, "ignored_listing", listingLimit) };
  }
}
