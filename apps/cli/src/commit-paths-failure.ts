// Why a commit check has no list of the commit's paths. Three causes ask for three answers: Git that
// ran into its limit wants a look at the host, Git that failed a look at the checkout, and anything
// else is Lervo's own fault and is never told as Git's.
import type { DocumentFreshnessUnlistedPaths } from "@lervo/repository-knowledge";

/** Git had not listed the paths when the time a check gives it passed. */
export class CommitPathsLateError extends Error {
  constructor() {
    super("Git did not list the staged paths in time.");
    this.name = "CommitPathsLateError";
  }
}

/** What `execFile` rejects with: `cmd` for every process that failed, `killed` at its limit. */
interface ProcessFailure {
  readonly cmd?: unknown;
  readonly code?: unknown;
  readonly killed?: unknown;
  readonly signal?: unknown;
  readonly stderr?: unknown;
}

/** How Git ended, and the first line it said about it. */
function gitFailure({ code, signal, stderr }: ProcessFailure): string {
  const end =
    typeof code === "number"
      ? `git exited with ${code}`
      : `git did not answer (${typeof code === "string" ? code : String(signal)})`;
  const said = typeof stderr === "string" ? stderr.trim().split("\n", 1)[0]! : "";
  return said === "" ? end : `${end}: ${said}`;
}

/** Names why listing a commit's paths threw. */
export function commitPathsFailure(error: unknown): DocumentFreshnessUnlistedPaths {
  const failure = (typeof error === "object" && error !== null ? error : {}) as ProcessFailure;
  if (error instanceof CommitPathsLateError || failure.killed === true)
    return { reasonCode: "staged_paths_timed_out" };
  if (typeof failure.cmd === "string")
    return { reasonCode: "staged_paths_unavailable", failure: gitFailure(failure) };
  return { reasonCode: "check_failed", failure: String(error) };
}
