/**
 * One poll of the forge for every waited anchor (ADR-0695 part 2, "Where Lervo learns of them"):
 * one GraphQL request a minute, only while a commitment waits on a forge event. It reads each
 * waited pull request's state, head, and checks, its reviews and comments when a wait reads them,
 * and each waited release tag. The answer serves the anchor check as its probes, so a wait is
 * decided by the same verdicts as at the gate, with no second request per anchor.
 */
import {
  ANCHOR_LIMIT,
  AnchorProbeError,
  type Anchor,
  type AnchorProbes,
  type ForgeObservation,
  type PullRequestNow,
} from "@lervo/repository-knowledge";

import { ciOfCommit, forgeRequest, ROLLUP_FIELDS, type RollupCommit } from "./anchor-probes.js";
import type { Runner } from "./knowledge-publication-github-cli.js";

/** An anchor a forge wait names, and whether a `review_commented` wait reads its comments. */
export interface PolledAnchor {
  readonly anchor: Extract<Anchor, { kind: "pull_request" | "tag" }>;
  readonly comments: boolean;
}

export interface ForgePoll {
  /** The poll's answer as anchor-check probes; plan items and files come from `rest`. */
  readonly probes: AnchorProbes;
  /** The reviews and comments read, as poll records; none carries an agent. */
  readonly observations: readonly ForgeObservation[];
}

/** The newest reviews, and the newest comments, read per pull request. */
const COMMENTS_READ = 20;
const REPOSITORY = /^([\w.-]+)\/([\w.-]+)$/u;
const TAG_NAME = /^[\w.-]{1,128}$/u;
const COMMIT = /^[0-9a-f]{7,40}$/iu;

interface PullRequestAnswer {
  state?: string;
  merged?: boolean;
  headRefOid?: string;
  mergeCommit?: { oid?: string } | null;
  headCommit?: { nodes?: { commit?: CommitAnswer }[] } | null;
  reviews?: { nodes?: CommentAnswer[] };
  comments?: { nodes?: CommentAnswer[] };
}
type CommitAnswer = RollupCommit;
interface CommentAnswer {
  id?: string;
  createdAt?: string;
  viewerDidAuthor?: boolean;
}
interface TagAnswer {
  target?: { oid?: string; target?: { oid?: string } } | null;
}

const ROLLUP = ROLLUP_FIELDS;

/**
 * The poll's one query: each repository once, each pull request and tag under it by alias.
 * Names and numbers are checked before they enter the query, so no value is quoted from input.
 */
function forgePollQuery(repository: string, polled: readonly PolledAnchor[]): string {
  const byRepository = new Map<string, string[]>();
  const add = (name: string, field: string) =>
    byRepository.set(name, [...(byRepository.get(name) ?? []), field]);
  polled.slice(0, ANCHOR_LIMIT).forEach(({ anchor, comments }, index) => {
    if (anchor.kind === "tag") {
      if (TAG_NAME.test(anchor.name))
        add(
          repository,
          `a${index}: ref(qualifiedName: "refs/tags/${anchor.name}") { target { oid ... on Tag { target { oid } } } }`,
        );
      return;
    }
    if (!REPOSITORY.test(anchor.repository) || !Number.isSafeInteger(anchor.number)) return;
    // A commit is a repository's object, not a pull request's, so it has its own alias.
    if (anchor.commit !== undefined && COMMIT.test(anchor.commit))
      add(
        anchor.repository,
        `n${index}: object(expression: "${anchor.commit.toLowerCase()}") { ... on Commit { ${ROLLUP} } }`,
      );
    const read = comments
      ? ` reviews(last: ${COMMENTS_READ}) { nodes { id createdAt viewerDidAuthor } } comments(last: ${COMMENTS_READ}) { nodes { id createdAt viewerDidAuthor } }`
      : "";
    add(
      anchor.repository,
      `a${index}: pullRequest(number: ${anchor.number}) { state merged headRefOid mergeCommit { oid } headCommit: commits(last: 1) { nodes { commit { ${ROLLUP} } } }${read} }`,
    );
  });
  const repositories = [...byRepository].map(([name, fields], index) => {
    const [, owner, repo] = REPOSITORY.exec(name) as RegExpExecArray;
    return `r${index}: repository(owner: "${owner}", name: "${repo}") { ${fields.join(" ")} }`;
  });
  return `query { ${repositories.join(" ")} }`;
}

/**
 * Asks the forge once for every polled anchor. A request that fails rejects every anchor with the
 * anchor check's reason, which the caller records once as attention and stops polling on.
 */
export async function pollForge(input: {
  readonly gh: Runner;
  /** The checkout's repository, `owner/name`, where its release tags live. */
  readonly repository: string;
  readonly polled: readonly PolledAnchor[];
  readonly rest: AnchorProbes;
}): Promise<ForgePoll> {
  const polled = input.polled.slice(0, ANCHOR_LIMIT);
  const text = await forgeRequest(() =>
    input
      .gh(["api", "graphql", "-f", `query=${forgePollQuery(input.repository, polled)}`])
      .catch((error: unknown) => {
        // One alias that names nothing, such as an issue number, fails the whole call but leaves
        // the others' answers in `data`: those still decide, and the failed alias names nothing.
        const partial = partialData(error);
        if (partial !== null) return partial;
        throw error;
      }),
  );
  if (text === null) throw new AnchorProbeError("forge_unreachable");
  return forgePollAnswer(text, polled, input.rest);
}

/** The printed answer of a failed GraphQL call that still holds `data`, or null. */
function partialData(error: unknown): string | null {
  const stdout = (error as { stdout?: unknown } | null)?.stdout;
  if (typeof stdout !== "string" || stdout.trim() === "") return null;
  try {
    const data = (JSON.parse(stdout) as { data?: unknown } | null)?.data;
    return data !== null && typeof data === "object" ? stdout : null;
  } catch {
    return null;
  }
}

/** The poll's answer, read back by the same aliases the query gave. */
function forgePollAnswer(
  text: string,
  polled: readonly PolledAnchor[],
  rest: AnchorProbes,
): ForgePoll {
  const data = (JSON.parse(text) as { data?: Record<string, Record<string, unknown> | null> }).data;
  const fields = new Map<string, unknown>();
  for (const answer of Object.values(data ?? {}))
    for (const [alias, value] of Object.entries(answer ?? {})) fields.set(alias, value);
  const pullRequests = new Map<string, PullRequestNow | null>();
  const tags = new Map<string, string | null>();
  const observations: ForgeObservation[] = [];
  polled.forEach(({ anchor }, index) => {
    if (!fields.has(`a${index}`)) return;
    const value = fields.get(`a${index}`);
    if (anchor.kind === "tag") {
      const target = (value as TagAnswer | null)?.target;
      const commit = target?.target?.oid ?? target?.oid;
      tags.set(anchor.name, typeof commit === "string" ? commit.toLowerCase() : null);
      return;
    }
    const pull = value as PullRequestAnswer | null;
    const named = fields.get(`n${index}`) as CommitAnswer | null | undefined;
    pullRequests.set(
      pullRequestKey(anchor.repository, anchor.number, anchor.commit),
      pull === null ? null : pullRequestNow(pull, anchor.commit, named ?? null),
    );
    const target = {
      kind: "pull_request" as const,
      repository: anchor.repository,
      number: anchor.number,
    };
    for (const node of [...(pull?.reviews?.nodes ?? []), ...(pull?.comments?.nodes ?? [])])
      if (typeof node.createdAt === "string" && typeof node.id === "string")
        observations.push({
          anchor: target,
          event: "review_commented",
          agentId: null,
          source: "poll",
          occurredAt: node.createdAt,
          forgeId: node.id,
          ownAccount: node.viewerDidAuthor === true,
        });
  });
  const unpolled = () => new AnchorProbeError("forge_unreachable");
  return {
    observations,
    probes: {
      pullRequest: async (name, number, commit) => {
        const key = pullRequestKey(name, number, commit);
        if (!pullRequests.has(key)) throw unpolled();
        return pullRequests.get(key) ?? null;
      },
      tag: async (name) => {
        if (!tags.has(name)) throw unpolled();
        return tags.get(name) ?? null;
      },
      planItems: rest.planItems,
      fileSha256: rest.fileSha256,
    },
  };
}

/**
 * A pull request from the poll. The poll does not compare a named commit with the branch, so
 * `commitOnBranch` is null; a wait reads the state and the checks, never the branch.
 */
function pullRequestNow(
  pull: PullRequestAnswer,
  commit: string | undefined,
  named: CommitAnswer | null,
): PullRequestNow {
  if (typeof pull.headRefOid !== "string")
    throw new Error("The forge answered a pull request without a head.");
  const merged = pull.merged === true;
  const state = merged ? "merged" : pull.state === "OPEN" ? "open" : "closed";
  const head = pull.headRefOid.toLowerCase();
  const nodes = pull.headCommit?.nodes;
  const checked = commit !== undefined && COMMIT.test(commit) ? named : nodes?.at(-1)?.commit;
  // An open pull request's checks are read; a commit the forge does not know has none to read.
  const ci = state !== "open" ? undefined : checked == null ? null : ciOfCommit(checked);
  return {
    state,
    head,
    ...(merged && typeof pull.mergeCommit?.oid === "string"
      ? { mergeCommit: pull.mergeCommit.oid.toLowerCase() }
      : {}),
    commitOnBranch: null,
    ...(ci === undefined ? {} : { ci }),
  };
}

function pullRequestKey(repository: string, number: number, commit: string | undefined): string {
  return `${repository.toLowerCase()}#${number}@${commit?.toLowerCase() ?? ""}`;
}
