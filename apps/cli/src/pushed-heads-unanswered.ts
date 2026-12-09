// ADR-0795: pushed heads a turn's end could not check. When Git cannot say whether a push reached
// its remote, the end keeps none of the checkout's heads and leaves its marker for the next end.
// That check has not finished (owner rule `rule_71ba2fb394f82b0827829cd2`), so each end notes the
// checkout in a private record of the repository's Lervo state, and the next end that gets Git's
// answer there removes it. The attention report shows `pushed_heads_unanswered` while any is left.
import { resolve } from "node:path";

import type { PushedHeadsUnansweredAttentionItemV1 } from "@lervo/application-contract";
import { sha256 } from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

/** One private record per repository, beside the other knowledge hook records. */
export const PUSHED_HEADS_UNANSWERED = ".lervo/state/knowledge/pushed-heads-unanswered.json";
/** The checkouts the record keeps, the latest unanswered first to stay. */
const MAXIMUM_CHECKOUTS = 32;
const MAXIMUM_BYTES = 16 * 1024;

/** A checkout whose latest end could not check its pushed heads. It holds no path, only a digest. */
export interface UnansweredCheckout {
  /** The sha256 of the checkout's path. */
  readonly checkout: string;
  readonly firstAt: string;
  readonly since: string;
  readonly heads: number;
}

function entry(value: unknown): UnansweredCheckout | null {
  const item = value as Record<string, unknown> | null;
  if (
    typeof item?.checkout !== "string" ||
    typeof item.firstAt !== "string" ||
    Number.isNaN(Date.parse(item.firstAt)) ||
    typeof item.since !== "string" ||
    Number.isNaN(Date.parse(item.since)) ||
    typeof item.heads !== "number" ||
    !Number.isSafeInteger(item.heads) ||
    item.heads < 1
  )
    return null;
  return { checkout: item.checkout, firstAt: item.firstAt, since: item.since, heads: item.heads };
}

/** The checkouts left unanswered in the repository at `root`; a record that does not read has none. */
export async function readPushedHeadsUnanswered(root: string): Promise<UnansweredCheckout[]> {
  const file = await readPrivateJsonFile(resolve(root, PUSHED_HEADS_UNANSWERED), MAXIMUM_BYTES);
  if (file.status !== "read") return [];
  const checkouts = (file.value as { checkouts?: unknown } | null)?.checkouts;
  if (!Array.isArray(checkouts)) return [];
  return checkouts.map(entry).filter((item): item is UnansweredCheckout => item !== null);
}

/**
 * Notes what one end in `checkout` got from Git: `heads` it could not check, or none. A checkout
 * that stays unanswered keeps the time it was first; one answered is removed. Nothing is written
 * when nothing changes from a record with no entry for the checkout.
 */
export async function notePushedHeadsAnswer(
  root: string,
  checkout: string,
  heads: number,
  now: Date,
): Promise<void> {
  const earlier = await readPushedHeadsUnanswered(root);
  const digest = sha256(checkout);
  const own = earlier.find((item) => item.checkout === digest);
  if (heads === 0 && own === undefined) return;
  const others = earlier.filter((item) => item.checkout !== digest);
  const at = now.toISOString();
  const checkouts =
    heads === 0
      ? others
      : [...others, { checkout: digest, firstAt: own?.firstAt ?? at, since: at, heads }];
  await writePrivateJsonFile(resolve(root, PUSHED_HEADS_UNANSWERED), {
    schemaVersion: 1,
    checkouts: checkouts.slice(-MAXIMUM_CHECKOUTS),
  });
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
