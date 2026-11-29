import type { KnowledgePublicationPullRequest } from "./knowledge-publication-forge.js";
import { InvalidResponse, type Runner } from "./knowledge-publication-github-cli.js";

/**
 * The GitHub forge's pull request reads through `gh pr list` and `gh pr view`: the response shape
 * of one pull request, and the lists the publisher finds pull requests by (ADR-0603, ADR-0686).
 */

export const PULL_REQUEST_FIELDS = "number,url,state,headRefOid,title,body,mergeCommit";

export function pullRequest(value: unknown): KnowledgePublicationPullRequest {
  const item = value as Record<string, unknown> | null;
  const state = String(item?.state ?? "").toLowerCase();
  if (
    item === null ||
    !Number.isSafeInteger(item.number) ||
    typeof item.url !== "string" ||
    typeof item.headRefOid !== "string" ||
    (state !== "open" && state !== "merged" && state !== "closed")
  )
    throw new InvalidResponse("The GitHub pull request response is invalid.");
  return {
    number: item.number as number,
    url: item.url,
    state,
    headSha: item.headRefOid,
    title: typeof item.title === "string" ? item.title : "",
    body: typeof item.body === "string" ? item.body : "",
    mergeCommit:
      typeof (item.mergeCommit as { oid?: unknown } | null)?.oid === "string"
        ? (item.mergeCommit as { oid: string }).oid
        : null,
  };
}

/**
 * The open pull request from this repository's `head` into `base`. ADR-0603: `--head` matches a
 * branch name in any fork, so only the pull request from this repository's own branch counts.
 */
export async function findOwnPullRequest(
  run: Runner,
  head: string,
  base: string,
): Promise<KnowledgePublicationPullRequest | null> {
  const list = JSON.parse(
    await run([
      "pr",
      "list",
      "--head",
      head,
      "--base",
      base,
      "--state",
      "open",
      "--limit",
      "20",
      "--json",
      `${PULL_REQUEST_FIELDS},isCrossRepository`,
    ]),
  ) as unknown[];
  if (!Array.isArray(list)) throw new InvalidResponse("The GitHub pull request list is invalid.");
  const own = list.find(
    (item) => (item as { isCrossRepository?: unknown } | null)?.isCrossRepository === false,
  );
  return own === undefined ? null : pullRequest(own);
}

/** More open pull requests with one label than this make the answer unreadable, never partial. */
const LABELED_PULL_REQUEST_LIMIT = 50;

/**
 * ADR-0686: open pull requests from this repository into `base` that carry `label`. A pull
 * request from a fork is skipped: the release workflow prepares only same-repository heads.
 */
export async function labeledPullRequests(
  run: Runner,
  base: string,
  label: string,
): Promise<number[]> {
  const list = JSON.parse(
    await run([
      "pr",
      "list",
      "--base",
      base,
      "--label",
      label,
      "--state",
      "open",
      "--limit",
      String(LABELED_PULL_REQUEST_LIMIT + 1),
      "--json",
      "number,isCrossRepository",
    ]),
  ) as unknown;
  if (!Array.isArray(list) || list.length > LABELED_PULL_REQUEST_LIMIT)
    throw new InvalidResponse("The GitHub labeled pull request list is invalid.");
  return list.flatMap((item) => {
    const value = item as { number?: unknown; isCrossRepository?: unknown } | null;
    if (value === null || typeof value !== "object" || !Number.isSafeInteger(value.number))
      throw new InvalidResponse("The GitHub labeled pull request list is invalid.");
    return value.isCrossRepository === false ? [value.number as number] : [];
  });
}
