// What a `gh api` command sends to GitHub, read from its words alone: the pull request it merges
// (ADR-0725). Only the statement's own words are read. Nothing here runs `gh` or reads the
// network. Whether a call posts a review or sets a title is not read here: the turn judgment reads
// the call itself (ADR-0808).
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
