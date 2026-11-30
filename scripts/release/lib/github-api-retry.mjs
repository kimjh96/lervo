import { execFileSync } from "node:child_process";

// GitHub answers an exhausted Actions token with HTTP 403 "API rate limit exceeded" (or a
// secondary limit) and sometimes with 429; any other failure is not worth waiting for.
const rateLimited = /API rate limit exceeded|secondary rate limit|HTTP 429/iu;

/** The waits before each retry: 1, 2, 4 and 8 minutes, 15 in all, inside a 30-minute job. */
export const GITHUB_API_RETRY_DELAYS_MS = Object.freeze([60_000, 120_000, 240_000, 480_000]);

/** Blocks the process; release commands are short scripts with no other work to keep running. */
function pause(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function failureText(error) {
  return [error?.stderr, error?.stdout, error?.message].filter(Boolean).join("\n");
}

/**
 * A `gh api` reader that waits out a rate limit instead of failing the release run. Each retry
 * logs one line to standard error; after the last wait the original error is thrown.
 */
export function createGitHubApi({
  maxBuffer = 4 * 1024 * 1024,
  delays = GITHUB_API_RETRY_DELAYS_MS,
  run = (path) => execFileSync("gh", ["api", path], { encoding: "utf8", maxBuffer }),
  sleep = pause,
  log = (line) => process.stderr.write(`${line}\n`),
} = {}) {
  return (path) => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return JSON.parse(run(path));
      } catch (error) {
        if (attempt >= delays.length || !rateLimited.test(failureText(error))) throw error;
        log(`github_api_rate_limited: retrying in ${delays[attempt] / 1000}s (${path})`);
        sleep(delays[attempt]);
      }
    }
  };
}
