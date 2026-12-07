// What a `gh` command sends to GitHub, read from its words alone: the pull request a `gh api` call
// merges (ADR-0725), whether it posts a review or a comment, and the title a `gh pr create` or
// `gh pr edit` sets (ADR-0743). Nothing here runs `gh` or reads the network.

/** `gh api`'s options whose value is the next word. */
const API_TAKES_VALUE = new Set([
  "-X",
  "--method",
  "-H",
  "--header",
  "-f",
  "--raw-field",
  "-F",
  "--field",
  "--input",
  "-q",
  "--jq",
  "-t",
  "--template",
  "--hostname",
  "--cache",
  "-p",
  "--preview",
]);
const API_FIELDS = new Set(["-f", "--raw-field", "-F", "--field", "--input"]);
const API_HOST = String.raw`(?:https?:\/\/[^/]+(?:\/api\/v3)?)?\/?`;
const PULL_MERGE = new RegExp(
  String.raw`^${API_HOST}(?:repos\/([^/]+\/[^/]+)\/)?pulls\/(\d{1,9})\/merge\/?(?:[?#].*)?$`,
  "u",
);
/**
 * The REST endpoints that hold a pull request's reviews and comments: a review and its comments,
 * a review comment and its replies, and a conversation comment, which GitHub keeps as an issue
 * comment whether the number is an issue or a pull request.
 */
const REVIEW_OR_COMMENT = new RegExp(
  String.raw`^${API_HOST}(?:repos\/[^/]+\/[^/]+\/)?(?:pulls\/(?:\d{1,9}\/(?:reviews|comments)|comments)|issues\/(?:\d{1,9}\/)?comments)(?:[/?#].*)?$`,
  "u",
);
/** The GraphQL mutations that add or submit a review, a review comment, or a comment. */
const REVIEW_OR_COMMENT_MUTATION =
  /\b(?:addPullRequestReview|addPullRequestReviewComment|addPullRequestReviewThread|addPullRequestReviewThreadReply|submitPullRequestReview|updatePullRequestReview|updatePullRequestReviewComment|addComment|updateIssueComment)\b/u;

/** A `gh api` request: its endpoint and method. `gh api` sends `GET` unless a method is named or a field is given. */
function apiRequest(words: readonly string[]): { endpoint: string | undefined; method: string } {
  let method: string | undefined;
  let fields = false;
  let endpoint: string | undefined;
  for (let at = 2; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === "-X" || word === "--method") method = words[at + 1];
    else if (word.startsWith("--method=")) method = word.slice("--method=".length);
    else if (/^-X[A-Za-z]+$/u.test(word)) method = word.slice(2);
    if (API_FIELDS.has(word) || /^--(?:raw-)?field=/u.test(word)) fields = true;
    if (API_TAKES_VALUE.has(word)) at += 1;
    else if (!word.startsWith("-") && endpoint === undefined) endpoint = word;
  }
  return { endpoint, method: (method ?? (fields ? "POST" : "GET")).toUpperCase() };
}

/**
 * A `gh api` call that merges a pull request (ADR-0725): a request to `…/pulls/<number>/merge`
 * whose method is not `GET`, or a GraphQL `mergePullRequest` mutation. The repository is the one
 * the path names, unless it is written with `{owner}/{repo}` placeholders, which name the
 * checkout's own.
 */
export function apiMerge(
  words: readonly string[],
): { pullRequest?: number; repository?: string; targetUnknown?: true } | null {
  const { endpoint, method } = apiRequest(words);
  // A GraphQL merge names its pull request by node ID, which Git cannot read, so its target is
  // unknown and a hold that needs it refuses the merge.
  if (endpoint === "graphql")
    return words.some((word) => /\b(?:mergePullRequest|enablePullRequestAutoMerge)\b/u.test(word))
      ? { targetUnknown: true }
      : null;
  const target = PULL_MERGE.exec(endpoint ?? "");
  if (target === null || method === "GET") return null;
  return {
    pullRequest: Number(target[2]),
    ...(target[1] === undefined || target[1].includes("{") ? {} : { repository: target[1] }),
  };
}

/**
 * Whether a `gh api` call posts a review or a comment to GitHub (ADR-0743, `3b62`): a request
 * other than `GET` or `DELETE` to a review or comment endpoint, or a GraphQL mutation that adds,
 * submits, or edits one.
 */
export function apiPostsReview(words: readonly string[]): boolean {
  const { endpoint, method } = apiRequest(words);
  if (endpoint === "graphql") return words.some((word) => REVIEW_OR_COMMENT_MUTATION.test(word));
  return method !== "GET" && method !== "DELETE" && REVIEW_OR_COMMENT.test(endpoint ?? "");
}

/**
 * The title a `gh pr create` or `gh pr edit` sets with `--title`, `-t`, or `--title=`, the last
 * one when it is given twice, or null when it sets none. Words after `--` are not read.
 */
export function pullRequestTitle(words: readonly string[]): string | null {
  let title: string | null = null;
  for (let at = 3; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === "--") break;
    if ((word === "--title" || word === "-t") && words[at + 1] !== undefined) {
      title = words[at + 1]!;
      at += 1;
    } else if (word.startsWith("--title=")) title = word.slice("--title=".length);
  }
  return title;
}
