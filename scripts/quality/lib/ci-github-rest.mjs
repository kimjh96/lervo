// GitHub REST calls with an Actions job's token, for CI scripts that must stop before they spend
// the hourly budget kept for releases (ADR-0718).

/** The most entries GitHub returns on one page of a list. */
export const PAGE_SIZE = 100;

/** GitHub refuses a commit status whose description has more characters. */
export const STATUS_DESCRIPTION_LIMIT = 140;

/**
 * A GitHub REST call that failed; `status` is the HTTP status, or 0 when none arrived. `rateLimited`
 * tells a spent limit, which also comes as HTTP 403, from a refusal of what the call asked.
 * `workflowText` tells that the login may not write a workflow file the call would have written.
 */
export class GitHubCallError extends Error {
  constructor(message, status, { rateLimited = status === 429, workflowText = false } = {}) {
    super(message);
    this.status = status;
    this.rateLimited = rateLimited;
    this.workflowText = workflowText;
  }
}

/** Whether GitHub answered the failed call with one of the HTTP `statuses`. */
export const refusedWith = (error, ...statuses) =>
  error instanceof GitHubCallError && statuses.includes(error.status);

/** A refusal of this one call: no network failure, no HTTP 5xx, and no spent rate limit. */
export const refusedCall = (error) =>
  error instanceof GitHubCallError &&
  error.status >= 400 &&
  error.status < 500 &&
  !error.rateLimited;

/**
 * Why GitHub refused, which only the answer's text tells: it names every limit there, though only some
 * of these answers carry a header, and it refuses workflow files with HTTP 403 or 409.
 */
async function refusalCauses(response) {
  const text = await response.text().catch(() => "");
  return {
    rateLimited: response.status === 429 || (response.status === 403 && /rate limit/iu.test(text)),
    workflowText: /refusing to allow .* to create or update workflow/u.test(text),
  };
}

/** The Actions token's hour ran down to the release reserve (ADR-0718). */
export class BudgetSpentError extends Error {}

/** How long one call may take. */
const CALL_TIMEOUT_MS = 30_000;

/**
 * GitHub REST calls with the job's token: `api(path)` reads and `api(path, { method, body })`
 * writes. Each call fails after `timeoutMs`. With `limit`, the calls stop at that many and throw
 * `BudgetSpentError` instead of spending the release reserve.
 */
export function githubApi({
  token = process.env.GH_TOKEN,
  baseUrl = process.env.GITHUB_API_URL ?? "https://api.github.com",
  limit = Infinity,
  timeoutMs = CALL_TIMEOUT_MS,
} = {}) {
  let spent = 0;
  return async (path, { method = "GET", body } = {}) => {
    if (spent >= limit) throw new BudgetSpentError(`github_budget_spent: ${spent} calls, ${path}`);
    spent += 1;
    let response;
    try {
      response = await fetch(`${baseUrl}/${path}`, {
        method,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "x-github-api-version": "2022-11-28",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new GitHubCallError(`github_call_failed: ${method} ${path}: ${error.message}`, 0);
    }
    if (!response.ok)
      throw new GitHubCallError(
        `github_call_failed: HTTP ${response.status} ${method} ${path}`,
        response.status,
        await refusalCauses(response),
      );
    return response.status === 204 ? null : response.json();
  };
}

/**
 * `api` with each call tried again after a network failure or an HTTP 5xx, `attempts` times in
 * all, waiting `delayMs` and then twice as long before each new try. A refusal (4xx) and the last
 * failure throw as they came.
 */
export function retryTransient(api, { attempts = 3, delayMs = 2_000, sleep = defaultSleep } = {}) {
  return async (path, options) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await api(path, options);
      } catch (error) {
        const transient =
          error instanceof GitHubCallError && (error.status === 0 || error.status >= 500);
        if (!transient || attempt >= attempts) throw error;
        await sleep(delayMs * 2 ** (attempt - 1));
      }
    }
  };
}

function defaultSleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

/** Every page of a list call, up to `pageLimit` pages of 100; `pick` takes one page's items. */
export async function allPages(api, path, pick = (page) => page, { pageLimit = 30 } = {}) {
  const items = [];
  for (let page = 1; page <= pageLimit; page += 1) {
    const batch =
      pick(
        await api(`${path}${path.includes("?") ? "&" : "?"}per_page=${PAGE_SIZE}&page=${page}`),
      ) ?? [];
    items.push(...batch);
    if (batch.length < 100) return items;
  }
  return items;
}

/** The core budget left this hour, or null when it cannot be read. Reading it costs nothing. */
export async function readCoreBudget(api) {
  try {
    const core = (await api("rate_limit"))?.resources?.core ?? null;
    return Number.isSafeInteger(core?.remaining) ? core : null;
  } catch {
    return null;
  }
}
