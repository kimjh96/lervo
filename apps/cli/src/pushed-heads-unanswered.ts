// ADR-0795: pushed heads a turn's end could not check. When Git cannot say whether a push reached
// its remote, the end keeps none of the checkout's heads and leaves its marker for the next end.
// That check has not finished (owner rule `rule_71ba2fb394f82b0827829cd2`), so each end notes the
// checkout in a private file of its own under the repository's Lervo state, and the next end that
// gets Git's answer there removes it. The attention report shows `pushed_heads_unanswered` while
// any is left. One file per checkout means ends in different checkouts never write the same file.
import { lstat, readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import type { PushedHeadsUnansweredAttentionItemV1 } from "@lervo/application-contract";
import { sha256 } from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import type { ClaimedPushes } from "./work-pushed-marker.js";

/** One private file per checkout, named by the sha256 of its path, beside the other hook records. */
export const PUSHED_HEADS_UNANSWERED = ".lervo/state/knowledge/pushed-heads-unanswered";
/** The checkouts kept and read, the latest unanswered first to stay. */
const MAXIMUM_CHECKOUTS = 32;
const MAXIMUM_BYTES = 8 * 1024;
const FILE = /^[a-f0-9]{64}\.json$/u;

/** A checkout whose latest end could not check its pushed heads. */
export interface UnansweredCheckout {
  /** The sha256 of the checkout's path. */
  readonly checkout: string;
  readonly firstAt: string;
  readonly since: string;
  readonly heads: number;
}

interface NotedCheckout extends UnansweredCheckout {
  /** The checkout's path, so a checkout that no longer exists is not shown. */
  readonly path: string;
}

const fileOf = (directory: string, checkout: string) =>
  resolve(directory, `${sha256(checkout).slice("sha256:".length)}.json`);

const time = (value: unknown): value is string =>
  typeof value === "string" && !Number.isNaN(Date.parse(value));

async function noted(path: string): Promise<NotedCheckout | null> {
  const file = await readPrivateJsonFile(path, MAXIMUM_BYTES);
  if (file.status !== "read") return null;
  const item = file.value as Record<string, unknown> | null;
  if (
    typeof item?.checkout !== "string" ||
    !time(item.firstAt) ||
    !time(item.since) ||
    typeof item.heads !== "number" ||
    !Number.isSafeInteger(item.heads) ||
    item.heads < 1
  )
    return null;
  return {
    checkout: sha256(item.checkout),
    path: item.checkout,
    firstAt: item.firstAt,
    since: item.since,
    heads: item.heads,
  };
}

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** The files under `directory`, the latest written first. */
async function newestFirst(directory: string): Promise<string[]> {
  const names = (await readdir(directory).catch(() => [] as string[])).filter((name) =>
    FILE.test(name),
  );
  const files = await Promise.all(
    names.map(async (name) => {
      const path = resolve(directory, name);
      const written = await lstat(path).then(
        (stats) => stats.mtimeMs,
        () => null,
      );
      return { path, written };
    }),
  );
  return files
    .filter((file): file is { path: string; written: number } => file.written !== null)
    .sort(
      (first, second) => second.written - first.written || first.path.localeCompare(second.path),
    )
    .map(({ path }) => path);
}

/**
 * The checkouts left unanswered in the repository at `root`, at most the latest 32. A file that
 * does not read, and a checkout that no longer exists, is not shown.
 */
export async function readPushedHeadsUnanswered(root: string): Promise<UnansweredCheckout[]> {
  const files = (await newestFirst(resolve(root, PUSHED_HEADS_UNANSWERED))).slice(
    0,
    MAXIMUM_CHECKOUTS,
  );
  const found = await Promise.all(
    files.map(async (path) => {
      const item = await noted(path);
      return item !== null && (await exists(item.path)) ? item : null;
    }),
  );
  return found
    .filter((item): item is NotedCheckout => item !== null)
    .map(({ checkout, firstAt, since, heads }) => ({ checkout, firstAt, since, heads }));
}

/**
 * Removes, apart from the end's own file, the oldest files past the latest 32, and among the latest
 * the files that do not read or whose checkout no longer exists.
 */
async function prune(directory: string, own: string): Promise<void> {
  const files = (await newestFirst(directory)).filter((path) => path !== own);
  const kept = files.slice(0, MAXIMUM_CHECKOUTS - 1);
  const past = files.slice(MAXIMUM_CHECKOUTS - 1);
  const gone = await Promise.all(
    kept.map(async (path) => {
      const item = await noted(path);
      return item === null || !(await exists(item.path)) ? [path] : [];
    }),
  );
  await Promise.all([...past, ...gone.flat()].map((path) => rm(path, { force: true })));
}

/**
 * Notes what one end in `checkout` got from Git: `heads` it could not check, or none. A checkout
 * that stays unanswered keeps the time it was first; one answered is removed. The end writes and
 * removes only its checkout's file, so ends in other checkouts never undo it.
 */
export async function notePushedHeadsAnswer(
  root: string,
  checkout: string,
  heads: number,
  now: Date,
): Promise<void> {
  const directory = resolve(root, PUSHED_HEADS_UNANSWERED);
  const own = fileOf(directory, checkout);
  if (heads === 0) {
    await rm(own, { force: true });
    return;
  }
  const at = now.toISOString();
  const earlier = await noted(own);
  await writePrivateJsonFile(own, {
    schemaVersion: 1,
    checkout,
    firstAt: earlier?.path === checkout ? earlier.firstAt : at,
    since: at,
    heads,
  });
  await prune(directory, own);
}

/**
 * Claims the pushed heads of `worktree` and notes Git's answer for the attention report. A claim
 * outside Git notes nothing; a note that cannot be written leaves the claim as it is.
 */
export async function claimPushedHeadsNoted(
  checkout: { readonly repositoryRoot: string; readonly worktree: string },
  claim: (worktree: string) => Promise<ClaimedPushes | null>,
  now: () => Date,
): Promise<ClaimedPushes | null> {
  const claimed = await claim(checkout.worktree);
  if (claimed !== null)
    await notePushedHeadsAnswer(
      checkout.repositoryRoot,
      checkout.worktree,
      claimed.unanswered.length,
      now(),
    ).catch(() => undefined);
  return claimed;
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** One item while any checkout's latest end could not check its pushed heads. */
export function pushedHeadsUnansweredAttentionItems(
  checkouts: readonly UnansweredCheckout[] | null | undefined,
): PushedHeadsUnansweredAttentionItemV1[] {
  if (checkouts === null || checkouts === undefined || checkouts.length === 0) return [];
  const firstAt = checkouts.map((item) => item.firstAt).sort()[0]!;
  const since = checkouts
    .map((item) => item.since)
    .sort()
    .at(-1)!;
  const heads = checkouts.reduce((sum, item) => sum + item.heads, 0);
  return [
    {
      schemaVersion: 1,
      kind: "pushed_heads_unanswered",
      itemId: "pushed_heads_unanswered",
      state: "observed",
      checkouts: checkouts.length,
      heads,
      firstAt,
      since,
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction:
        `Git could not say whether ${plural(heads, "pushed head")} in ` +
        `${plural(checkouts.length, "checkout")} reached their remote, since ${firstAt}. Lervo ` +
        `kept none of them with a work record and asks Git again at each turn's end there, so a ` +
        `record whose heads they are lands only once Git answers.`,
    },
  ];
}

/** Who acts on the item: each turn's end in the checkout asks Git again. */
export function pushedHeadsUnansweredStep(item: PushedHeadsUnansweredAttentionItemV1) {
  return {
    actor: "turn end",
    waitingSince: item.firstAt,
    recommendation:
      "None while a later end answers; if it stays, check that Git answers within 5 seconds in the agent's worktree",
  };
}
