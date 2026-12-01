// Which stored proposals were offered to which session (delivery.md "Proposals for repository
// documents"). The record lives in the repository's common Git directory, so every worktree of a
// checkout and the convergence worker read the same one: an offer in a worktree session is known
// when the commit that applied it reaches the checkout that settles it. It holds item IDs, hashes,
// session digests, and times only. A lost or unreadable record means a proposal is offered again
// once, and `applied` may lack its session.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { commonGitPath } from "./knowledge-proposal-git.js";

/** At most this many offers are kept, newest first; an older one is offered again if it waits. */
export const MAXIMUM_PROPOSAL_OFFERS = 256;

export interface KnowledgeProposalOffer {
  /** The proposal item's content when it was offered; a changed proposal is offered again. */
  itemContentHash: string;
  sessionDigest: string | null;
  offeredAt: string;
  /** The bytes `apply` wrote when it merged the proposal with the checkout's own change. */
  appliedHash: string | null;
}

export type KnowledgeProposalOffers = Record<string, KnowledgeProposalOffer>;

const FILE = "knowledge-proposal-offers.json";

function parseOffers(text: string): KnowledgeProposalOffers {
  const value = JSON.parse(text) as { schemaVersion?: unknown; offers?: unknown };
  if (value.schemaVersion !== 1 || typeof value.offers !== "object" || value.offers === null)
    return {};
  const offers: KnowledgeProposalOffers = {};
  for (const [itemId, offer] of Object.entries(value.offers as Record<string, unknown>)) {
    const entry = offer as Partial<KnowledgeProposalOffer>;
    if (
      typeof entry?.itemContentHash === "string" &&
      (entry.sessionDigest === null || typeof entry.sessionDigest === "string") &&
      typeof entry.offeredAt === "string" &&
      (entry.appliedHash === null || typeof entry.appliedHash === "string")
    )
      offers[itemId] = {
        itemContentHash: entry.itemContentHash,
        sessionDigest: entry.sessionDigest,
        offeredAt: entry.offeredAt,
        appliedHash: entry.appliedHash,
      };
  }
  return offers;
}

/** The checkout's offers; an absent or unreadable record reads as none. */
export async function readKnowledgeProposalOffers(root: string): Promise<KnowledgeProposalOffers> {
  try {
    return parseOffers(await readFile(await commonGitPath(root, FILE), "utf8"));
  } catch {
    return {};
  }
}

/** Keeps the newest offers whose proposal the store still holds, written whole. */
export async function writeKnowledgeProposalOffers(
  root: string,
  offers: KnowledgeProposalOffers,
  held: ReadonlySet<string>,
): Promise<void> {
  const kept = Object.entries(offers)
    .filter(([itemId]) => held.has(itemId))
    .sort(([, left], [, right]) => right.offeredAt.localeCompare(left.offeredAt))
    .slice(0, MAXIMUM_PROPOSAL_OFFERS)
    .sort(([left], [right]) => left.localeCompare(right));
  const path = await commonGitPath(root, FILE);
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(
    temporary,
    `${JSON.stringify({ schemaVersion: 1, offers: Object.fromEntries(kept) }, null, 2)}\n`,
  );
  await rename(temporary, path);
}
