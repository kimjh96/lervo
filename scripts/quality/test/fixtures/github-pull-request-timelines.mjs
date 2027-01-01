// A GitHub GraphQL double for the open pull requests and their timelines (pli_57ba1bc5). It answers
// the query it receives the way GitHub does, not a fixed page: `pullRequests` keeps the states and
// the base branch the query names and pages by `first` and `after`; `timelineItems` keeps the item
// types the query names, then the `last` or `first` items; each item carries only the fields its
// `... on Type` fragment selects. A query that drops an event type, swaps `last` for `first`, or
// stops naming the base gets the answer GitHub would give it, so a test of `baseChanges` guards the
// query's text as well as how its answer is read. An argument the double does not know is an error,
// never a filter it skips. `commits` answers the head commit's status of each context the query
// names (ADR-1000), and a query gets only the lists it selects.

const PULL_REQUEST_ARGUMENTS = new Set(["states", "baseRefName", "first", "after"]);
const TIMELINE_ARGUMENTS = new Set(["first", "last", "itemTypes"]);
const COMMIT_ARGUMENTS = new Set(["last"]);
const CONTEXT_ARGUMENTS = new Set(["name"]);
const PULL_REQUEST_FIELDS = [
  "number",
  "title",
  "isDraft",
  "isCrossRepository",
  "headRefName",
  "headRefOid",
  "baseRefOid",
  "mergeStateStatus",
];

/**
 * The `POST graphql` route for `pullRequests`: each has `number`, `state` (OPEN by default),
 * `baseRefName` (`main` by default), `headRefOid`, `baseRefOid`, and `timeline`, its items oldest
 * first, each with `__typename` and the fields GitHub gives that type. `statuses` maps a context to
 * the state its head commit has, as GitHub writes it (`PENDING`), or to its `state` and
 * `description`. A query gets the fields it selects of either. `checkSuites` lists the suites of its
 * head commit as GitHub answers them, and `messageHeadline` and `author` are those of that commit.
 */
export function pullRequestTimelines(pullRequests) {
  return ({ body }) => {
    try {
      return { data: { repository: { pullRequests: answer(body, pullRequests) } } };
    } catch (error) {
      return { errors: [{ message: error.message }] };
    }
  };
}

function answer({ query, variables = {} }, pullRequests) {
  const listArguments = argumentsOf(query, "pullRequests", PULL_REQUEST_ARGUMENTS, variables);
  const timelineArguments = selects(query, "timelineItems")
    ? argumentsOf(query, "timelineItems", TIMELINE_ARGUMENTS, variables)
    : undefined;
  const pageSize = listArguments.first;
  if (!Number.isInteger(pageSize)) throw new Error("pullRequests needs `first`");
  // Without `states`, GitHub lists pull requests in every state.
  const states = listArguments.states === undefined ? undefined : [listArguments.states].flat();
  const kept = pullRequests.filter(
    (pullRequest) =>
      (states === undefined || states.includes(pullRequest.state ?? "OPEN")) &&
      (listArguments.baseRefName === undefined ||
        (pullRequest.baseRefName ?? "main") === listArguments.baseRefName),
  );
  const start = listArguments.after ? Number(listArguments.after.replace("cursor:", "")) : 0;
  const end = Math.min(start + pageSize, kept.length);
  const fragments = fragmentsOf(query);
  return {
    pageInfo: { hasNextPage: end < kept.length, endCursor: `cursor:${end}` },
    nodes: kept.slice(start, end).map((pullRequest) => {
      const node = Object.fromEntries(
        PULL_REQUEST_FIELDS.filter((field) => new RegExp(`\\b${field}\\b`, "u").test(query)).map(
          (field) => [field, pullRequest[field] ?? null],
        ),
      );
      if (timelineArguments)
        node.timelineItems = {
          nodes: timelineItems(pullRequest.timeline ?? [], timelineArguments).map((item) =>
            Object.fromEntries((fragments.get(item.__typename) ?? []).map((f) => [f, item[f]])),
          ),
        };
      if (selects(query, "commits")) node.commits = headCommit(query, variables, pullRequest);
      return node;
    }),
  };
}

/** Each context the query selects, under its alias when it has one, with the fields it asks for. */
function contextsOf(query, variables, statuses) {
  const answered = {};
  const selections = /(?:(\w+):\s*)?\bcontext\((?:"[^"]*"|[^)"])*\)\s*\{([^}]*)\}/gu;
  for (const [selection, alias = "context", fields] of query.matchAll(selections)) {
    if (alias in answered) throw new Error(`the query selects ${alias} twice: give one an alias`);
    const { name } = argumentsOf(selection, "context", CONTEXT_ARGUMENTS, variables);
    const found = typeof statuses[name] === "string" ? { state: statuses[name] } : statuses[name];
    const read = (field) => [field, found[field] ?? null];
    answered[alias] = found ? Object.fromEntries(fields.trim().split(/\s+/u).map(read)) : null;
  }
  return answered;
}

/** The newest commit with its statuses of the named contexts; `status` is null on one without any. */
function headCommit(query, variables, { headRefOid, statuses = {}, checkSuites = [], ...written }) {
  const { last } = argumentsOf(query, "commits", COMMIT_ARGUMENTS, variables);
  if (last !== 1)
    throw new Error("the double knows only the newest commit: commits needs `last: 1`");
  const status = Object.keys(statuses).length === 0 ? null : contextsOf(query, variables, statuses);
  const suites = selects(query, "checkSuites") ? { checkSuites: { nodes: checkSuites } } : {};
  const asked = Object.fromEntries(
    ["messageHeadline", "author"]
      .filter((field) => new RegExp(`\\b${field}\\b`, "u").test(query))
      .map((field) => [field, written[field] ?? null]),
  );
  return { nodes: [{ commit: { oid: headRefOid, status, ...suites, ...asked } }] };
}

function selects(query, field) {
  return new RegExp(`\\b${field}\\(`, "u").test(query);
}

function timelineItems(timeline, { first, last, itemTypes }) {
  if (!Number.isInteger(first) === !Number.isInteger(last))
    throw new Error("timelineItems needs exactly one of `first` and `last`");
  const kept = itemTypes
    ? timeline.filter((item) => itemTypes.includes(enumOf(item.__typename)))
    : timeline;
  return first === undefined ? kept.slice(-last) : kept.slice(0, first);
}

/** `BaseRefChangedEvent` as its `PullRequestTimelineItemsItemType` value, BASE_REF_CHANGED_EVENT. */
function enumOf(typename) {
  return typename.replace(/(?<=[a-z])(?=[A-Z])/gu, "_").toUpperCase();
}

function argumentsOf(query, field, known, variables) {
  const match = query.match(new RegExp(`\\b${field}\\(((?:"[^"]*"|[^)"])*)\\)`, "u"));
  if (!match) throw new Error(`the query does not select ${field} with arguments`);
  const parsed = {};
  for (const [, name, value] of match[1].matchAll(/(\w+):\s*(\[[^\]]*\]|"[^"]*"|\$?\w+)/gu)) {
    if (!known.has(name)) throw new Error(`${field} has no argument ${name}`);
    parsed[name] = valueOf(value, variables);
  }
  return parsed;
}

function valueOf(text, variables) {
  if (text.startsWith("$")) return variables[text.slice(1)] ?? undefined;
  if (text.startsWith('"')) return text.slice(1, -1);
  if (text.startsWith("["))
    return text
      .slice(1, -1)
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  return /^\d+$/u.test(text) ? Number(text) : text;
}

function fragmentsOf(query) {
  return new Map(
    [...query.matchAll(/\.\.\. on (\w+) \{([^}]*)\}/gu)].map(([, typename, fields]) => [
      typename,
      fields.trim().split(/\s+/u),
    ]),
  );
}
