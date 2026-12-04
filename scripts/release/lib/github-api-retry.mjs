import { execFileSync } from "node:child_process";

// GitHub answers an exhausted Actions token with HTTP 403 "API rate limit exceeded" (or a
// secondary limit) and sometimes with 429.
const rateLimited = /API rate limit exceeded|secondary rate limit|HTTP 429/iu;
// A 5xx is GitHub's own failure, and the same read often succeeds seconds later. On 2026-12-04
// the jobs listing of one main run answered 502 to five of eight identical reads.
const serverFailed = /\(HTTP 5\d\d\)/u;

/**
 * The waits before each rate-limited retry: 1, 2, 4 and 8 minutes, 15 in all, inside a 30-minute
 * job.
 */
export const GITHUB_API_RETRY_DELAYS_MS = Object.freeze([60_000, 120_000, 240_000, 480_000]);

/** The waits before each retry after a GitHub server error: 10, 20, 40 and 80 seconds. */
export const GITHUB_API_SERVER_RETRY_DELAYS_MS = Object.freeze([10_000, 20_000, 40_000, 80_000]);

/** Blocks the process; release commands are short scripts with no other work to keep running. */
function pause(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function failureText(error) {
  return [error?.stderr, error?.stdout, error?.message].filter(Boolean).join("\n");
}

/**
 * A `gh api` reader that waits out a rate limit or a GitHub server error instead of failing the
 * release run. Each kind keeps its own retry count. Each retry logs one line to standard error;
 * after the last wait of a kind the original error is thrown. Any other failure throws at once.
 */
export function createGitHubApi({
  maxBuffer = 4 * 1024 * 1024,
  delays = GITHUB_API_RETRY_DELAYS_MS,
  serverDelays = GITHUB_API_SERVER_RETRY_DELAYS_MS,
  run = (path) => execFileSync("gh", ["api", path], { encoding: "utf8", maxBuffer }),
  sleep = pause,
  log = (line) => process.stderr.write(`${line}\n`),
} = {}) {
  return (path) => {
    let limitedRetries = 0;
    let serverRetries = 0;
    for (;;) {
      try {
        return JSON.parse(run(path));
      } catch (error) {
        const text = failureText(error);
        let wait;
        if (rateLimited.test(text)) {
          if (limitedRetries >= delays.length) throw error;
          wait = delays[limitedRetries];
          limitedRetries += 1;
          log(`github_api_rate_limited: retrying in ${wait / 1000}s (${path})`);
        } else if (serverFailed.test(text)) {
          if (serverRetries >= serverDelays.length) throw error;
          wait = serverDelays[serverRetries];
          serverRetries += 1;
          log(`github_api_server_error: retrying in ${wait / 1000}s (${path})`);
        } else {
          throw error;
        }
        sleep(wait);
      }
    }
  };
}
