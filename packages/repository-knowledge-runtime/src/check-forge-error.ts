// Why the forge that runs a repository's checks was not read (ADR-0896), and the one place that
// reads that reason from what `gh` answered. Both `gh` adapters, a commit's checks and a day's
// workflow runs, ask through it.
import type { Runner } from "./github-cli-runner.js";

/** Why the forge was not read. Each is safe to keep and show: none carries what the forge printed. */
export const CHECK_FORGE_UNREAD = {
  forge_unsupported:
    "no remote is on a GitHub host `gh` knows; `gh auth login` adds a GitHub Enterprise host",
  forge_tool_missing: "`gh` is not installed; install it to read checks",
  forge_signed_out: "`gh` is not signed in; `gh auth login` signs it in",
  forge_refused: "GitHub refused the read; the signed-in account may not see this repository",
  forge_rate_limited: "GitHub's request limit is reached; the read is tried again later",
  forge_gone: "GitHub no longer keeps what was asked for",
  forge_rejected: "GitHub did not accept the request",
  forge_incomplete: "GitHub listed fewer runs than it counted",
  forge_unanswered: "GitHub did not answer",
} as const;

/** Reasons that hold for every commit alike, so asking about another one now is of no use. */
const FORGE_WIDE: ReadonlySet<keyof typeof CHECK_FORGE_UNREAD> = new Set([
  "forge_unsupported",
  "forge_tool_missing",
  "forge_signed_out",
  "forge_rate_limited",
]);

export class CheckForgeError extends Error {
  constructor(readonly code: keyof typeof CHECK_FORGE_UNREAD) {
    super(`${code}: ${CHECK_FORGE_UNREAD[code]}`);
  }

  get forgeWide(): boolean {
    return FORGE_WIDE.has(this.code);
  }
}

/** `gh`'s exit code for a command that needs a sign-in. */
const SIGN_IN_NEEDED = 4;
/** `gh` names a repository it cannot place on GitHub in words only. */
const NO_GITHUB_REMOTE =
  /no git remotes found|none of the git remotes configured .* known GitHub host/u;
const HTTP_STATUS = /\(HTTP (\d{3})\)/u;
/** GitHub answers a reached request limit with 403 as well as 429; only its words tell it apart. */
const RATE_LIMIT = /rate limit/iu;
/** What a refusing status means; another 4xx says only that the request was not accepted. */
const REFUSALS: Readonly<Record<number, CheckForgeError["code"]>> = {
  401: "forge_signed_out",
  403: "forge_refused",
  404: "forge_refused",
  410: "forge_gone",
  429: "forge_rate_limited",
};

/** `gh`'s own error can name hosts and credentials, so only what it means leaves the adapter. */
function unread(error: unknown): CheckForgeError {
  const { code, stderr } = error as { code?: unknown; stderr?: unknown };
  const words = typeof stderr === "string" ? stderr : "";
  const status = Number(HTTP_STATUS.exec(words)?.[1] ?? 0);
  if (code === "ENOENT") return new CheckForgeError("forge_tool_missing");
  if (code === SIGN_IN_NEEDED) return new CheckForgeError("forge_signed_out");
  if (NO_GITHUB_REMOTE.test(words)) return new CheckForgeError("forge_unsupported");
  if (status === 403 && RATE_LIMIT.test(words)) return new CheckForgeError("forge_rate_limited");
  if (status >= 400 && status < 500)
    return new CheckForgeError(REFUSALS[status] ?? "forge_rejected");
  return new CheckForgeError("forge_unanswered");
}

/** Runs one `gh` read, which rejects with a `CheckForgeError` when it is not answered. */
export async function askForge(run: Runner, args: string[]): Promise<string> {
  try {
    return await run(args);
  } catch (error) {
    throw unread(error);
  }
}

/** Every page of a `gh api` read of the repository, one JSON value for each line `each` prints. */
export async function listFromForge<T>(run: Runner, path: string, each: string): Promise<T[]> {
  const text = await askForge(run, [
    "api",
    `repos/{owner}/{repo}/${path}`,
    "--paginate",
    "--jq",
    each,
  ]);
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as T);
}
