// ADR-0930, ADR-1065: the decisions checkouts asked about, in the order their answers are waited for.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  decisionTextHash,
  documentAdr,
  type DecisionComparisonRequest,
  type DecisionComparisonStore,
} from "@lervo/repository-knowledge";

import type { ComparedDecision } from "./decision-comparison-questions.js";
import { readGitObjects } from "./git-object-batch.js";

/** A request whose decision never merged, and its answers, are dropped after this long. */
export const REQUEST_LIFETIME_MS = 30 * 24 * 60 * 60 * 1_000;

/** Which requests a pass has read, so one that arrives after it is told from the store's own writes. */
export interface SeenDecisionRequests {
  look(requests: readonly DecisionComparisonRequest[]): void;
  arrived(requests: readonly DecisionComparisonRequest[]): boolean;
  /** What was looked at last; null when nothing was. */
  looked(): readonly DecisionComparisonRequest[] | null;
}

export function seenDecisionRequests(): SeenDecisionRequests {
  let last: readonly DecisionComparisonRequest[] | null = null;
  let seen = new Set<string>();
  // Asking again for the same bytes asks nothing new, so the time is no part of the key.
  const key = ({ checkout, path, blob }: DecisionComparisonRequest) =>
    JSON.stringify([checkout, path, blob]);
  return {
    look(requests) {
      last = requests;
      seen = new Set(requests.map(key));
    },
    arrived: (requests) => requests.some((request) => !seen.has(key(request))),
    looked: () => last,
  };
}

/** Which requests come first; `left` is one whose checkout no longer holds what it asked about. */
const ORDER = { new_record: 0, changed_record: 1, left: 2 } as const;

/**
 * Whether the checkout still holds the decision it asked about. A branch switch or a later edit
 * leaves a request nobody may wait for. It is put last and not dropped, because the checkout may
 * come back to it. A file that cannot be read cannot be shown to hold it, which costs only its turn.
 */
async function stands(request: DecisionComparisonRequest, hash: string): Promise<boolean> {
  const content = await readFile(resolve(request.checkout, request.path), "utf8").catch(() => null);
  return content !== null && decisionTextHash(content, documentAdr(request.path, content)) === hash;
}

/**
 * The decisions checkouts asked about: a record the default branch does not have, then an edit of
 * one it has, then what its checkout left, each oldest first. A request ends when its decision is on
 * the default branch, its checkout or its bytes are gone, or it is older than its lifetime.
 */
export async function requestedDecisions(input: {
  store: DecisionComparisonStore;
  seen: SeenDecisionRequests;
  root: string;
  /** Decision hash of each record the default branch holds, by path. */
  merged: ReadonlyMap<string, string>;
  now: Date;
}): Promise<ComparedDecision[]> {
  const { store, merged } = input;
  const mergedHashes = new Set(merged.values());
  const requests = store.requests();
  const live = (request: DecisionComparisonRequest) =>
    input.now.getTime() - Date.parse(request.requestedAt) <= REQUEST_LIFETIME_MS &&
    existsSync(request.checkout);
  const texts = await readGitObjects(input.root, [
    ...new Set(requests.filter(live).map(({ blob }) => blob)),
  ]);
  const kept: { request: DecisionComparisonRequest; decision: ComparedDecision; order: number }[] =
    [];
  for (const request of requests) {
    const content = live(request) ? (texts.get(request.blob) ?? null) : null;
    const adr = content === null ? null : documentAdr(request.path, content);
    const hash = content === null || adr === null ? null : decisionTextHash(content, adr);
    if (content === null || hash === null || mergedHashes.has(hash)) {
      store.settleRequest(request);
      continue;
    }
    const held = merged.has(request.path) ? ORDER.changed_record : ORDER.new_record;
    kept.push({
      request,
      decision: { hash, path: request.path, adr, content },
      order: (await stands(request, hash)) ? held : ORDER.left,
    });
  }
  input.seen.look(kept.map(({ request }) => request));
  // The store gives them oldest first, and the sort keeps that within one order.
  kept.sort((left, right) => left.order - right.order);
  const decisions = new Map<string, ComparedDecision>();
  for (const { decision } of kept)
    if (!decisions.has(decision.hash)) decisions.set(decision.hash, decision);
  return [...decisions.values()];
}
