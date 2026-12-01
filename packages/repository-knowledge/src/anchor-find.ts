/**
 * The anchors a message names (Lervo ADE rooms, "Turns that waited, and anchors that moved"),
 * found as ADR-0538 finds prompt anchors: deterministically, with no provider call, never by
 * meaning. What text alone cannot decide, such as whether a bare `#N` is a pull request, is left
 * for the check to resolve through the forge.
 */
import { type Anchor, ANCHOR_LIMIT, anchorKey } from "./anchor-check.js";

/** The longest text read; a longer message is read up to it. */
const READ_LIMIT = 64 * 1024;

const FENCE = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[^\S\n]*$/gmu;
const OPEN_FENCE = /^ {0,3}(?:`{3,}|~{3,})/mu;
const EXPLICIT_PR = /\b(?:PR|pull request)\s*#?(\d{1,7})\b/giu;
const BARE_NUMBER = /(?<![\w/#&])#(\d{1,7})\b/gu;
const HEX = "[0-9a-f]{7,40}";
const NAMED_COMMIT = new RegExp(`(?:\\bhead\\s+\`?(${HEX})\\b|\`(${HEX})\`)`, "giu");
const PLAN_ITEM = /\bpli_([0-9a-f]{8,24})\b/gu;
const TAG = /(?<![\w.-])(v\d{1,4}\.\d{1,4}\.\d{1,4})(?![\w.-]*\w)/gu;

/**
 * The anchors `text` names, at most `ANCHOR_LIMIT`, in the order they first appear.
 * - A pull request as `PR #N`, `pull request N`, or a `/pull/N` link in `repository`, and a bare
 *   `#N`, which the check keeps only when the forge says it is a pull request.
 * - A commit in the same paragraph as exactly one pull request, as `head <sha>` or `` `<sha>` ``,
 *   with at least one letter, so a backticked number is not a commit. It is what the text named,
 *   never a claimed head.
 * - A plan item as `pli_` and 8 to 24 hex digits; the check resolves a prefix.
 * - A tag as `v<major>.<minor>.<patch>`.
 * Fenced code blocks are skipped: they hold logs and output, not what the message asks about.
 */
export function findAnchors(text: string, repository: string): Anchor[] {
  const prose = withoutCode(text.slice(0, READ_LIMIT));
  const found = new Map<string, Anchor>();
  const add = (anchor: Anchor) => {
    const key = anchorKey(anchor);
    if (!found.has(key) && found.size < ANCHOR_LIMIT) found.set(key, anchor);
  };
  for (const paragraph of prose.split(/\n[^\S\n]*\n/u)) {
    for (const anchor of pullRequestsOf(paragraph, repository)) add(anchor);
    for (const match of paragraph.matchAll(PLAN_ITEM))
      add({ kind: "plan_item", itemId: `pli_${match[1] as string}` });
    for (const match of paragraph.matchAll(TAG)) add({ kind: "tag", name: match[1] as string });
  }
  return [...found.values()];
}

/** The pull requests one paragraph names, with the commit it names when it names exactly one. */
function pullRequestsOf(paragraph: string, repository: string): Anchor[] {
  const explicit = new Set<number>();
  for (const match of paragraph.matchAll(EXPLICIT_PR)) explicit.add(Number(match[1]));
  const link = new RegExp(`github\\.com/${escaped(repository)}/pull/(\\d{1,7})\\b`, "giu");
  for (const match of paragraph.matchAll(link)) explicit.add(Number(match[1]));
  // An explicit mention's own `#N` is not a second, bare one.
  const unlabeled = paragraph.replace(EXPLICIT_PR, "");
  const bare = new Set<number>();
  for (const match of unlabeled.matchAll(BARE_NUMBER)) {
    const number = Number(match[1]);
    if (!explicit.has(number)) bare.add(number);
  }
  const numbers = [...explicit, ...bare];
  const commit = numbers.length === 1 ? namedCommit(paragraph) : undefined;
  return numbers.map((number) => ({
    kind: "pull_request" as const,
    repository,
    number,
    ...(commit === undefined ? {} : { commit }),
    ...(bare.has(number) ? { bare: true as const } : {}),
  }));
}

function namedCommit(paragraph: string): string | undefined {
  for (const match of paragraph.matchAll(NAMED_COMMIT)) {
    const sha = (match[1] ?? match[2] ?? "").toLowerCase();
    if (/[a-f]/u.test(sha)) return sha;
  }
  return undefined;
}

/** The text without fenced code. A fence that never closes runs to the end, as in CommonMark. */
function withoutCode(text: string): string {
  const closedRemoved = text.replace(FENCE, "");
  const open = OPEN_FENCE.exec(closedRemoved);
  return open === null ? closedRemoved : closedRemoved.slice(0, open.index);
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
