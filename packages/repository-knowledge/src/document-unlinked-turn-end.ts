// ADR-1088: the canonical documents a turn wrote, or took the last link from, that no other
// document links. The turn that leaves one is asked to link it, because it knows where it belongs.
import { resolve } from "node:path";

import {
  MAXIMUM_SUSPECT_DOCUMENTS,
  type DocumentFreshnessSuspicionSetV1,
} from "./document-freshness-suspicion-queue.js";
import { splitByUnlinkedNotice } from "./document-freshness-notice.js";
import type { DocumentLifecycleGitPort } from "./document-lifecycle-git.js";
import { documentLinksOf } from "./document-link-web.js";
import { archiveScopes, historicalDocumentMarker } from "./historical-documents.js";
import { currentLinkTargets, unlinkedAmong } from "./link-web-store.js";
import { relationWebTaxonomy } from "./relation-web-checkout.js";
import { relationWebReadsDocument } from "./relation-web-documents.js";
import { refreshRelationWebOfChange } from "./relation-web-change-refresh.js";
import type { RelationNeighborhoodChange } from "./relation-web-neighborhood.js";
import { readStoredRelationWeb } from "./relation-web-store-schema.js";
import { RELATION_WEB_STATE_PATH } from "./relation-web-store.js";

/** Those of `paths` that no other document links, by the web stored for the checkout. */
export function unlinkedDocuments(root: string, paths: readonly string[]): string[] {
  if (paths.length === 0) return [];
  const found = readStoredRelationWeb(resolve(root, RELATION_WEB_STATE_PATH), (database) =>
    unlinkedAmong(database, paths),
  );
  // No web is no answer: an unread one must not pass for "every document is linked".
  if (found === null) throw new Error("The stored relation web could not be read.");
  return found;
}

/**
 * What the documents of `change` linked when the web was last stored. That is before the turn's own
 * refresh, so it holds the links an earlier turn wrote and nobody committed. None without a web.
 */
export const linksStoredBefore = (
  root: string,
  { changedPaths, deletedPaths }: RelationNeighborhoodChange,
): string[] =>
  readStoredRelationWeb(resolve(root, RELATION_WEB_STATE_PATH), (database) =>
    currentLinkTargets(database, [...changedPaths, ...deletedPaths]),
  ) ?? [];

/**
 * The documents a turn answers for that nothing links now: those it wrote, and those a document it
 * changed or deleted linked at `base` or by `storedBefore`. The stored web has to be brought to the
 * turn first.
 */
export async function documentsLeftUnlinked(
  root: string,
  git: Pick<DocumentLifecycleGitPort, "blobs">,
  base: string,
  { changedPaths, deletedPaths }: RelationNeighborhoodChange,
  storedBefore: readonly string[],
): Promise<string[]> {
  const written = changedPaths.filter(relationWebReadsDocument);
  const before = [...written, ...deletedPaths.filter(relationWebReadsDocument)];
  if (before.length === 0) return [];
  const [blobs, taxonomy] = await Promise.all([
    git.blobs(before.map((path) => `${base}:${path}`)),
    relationWebTaxonomy(root),
  ]);
  const scopes = archiveScopes(taxonomy);
  const linkedBefore = before.flatMap((path) => {
    const content = blobs.get(`${base}:${path}`) ?? undefined;
    // The links of a historical document never counted, so it took none away.
    return content === undefined ||
      historicalDocumentMarker({ path, content, archiveScopes: scopes }) !== null
      ? []
      : documentLinksOf({ path, content }).map(({ target }) => target);
  });
  return unlinkedDocuments(root, [...new Set([...written, ...linkedBefore, ...storedBefore])]);
}

/** Every document `set` holds as unlinked, whether a turn was told of it or not. */
export const documentsNamedUnlinked = (set: DocumentFreshnessSuspicionSetV1): string[] => [
  ...(set.unlinkedDocuments ?? []),
  ...(set.unlinkedUntoldDocuments ?? []),
];

/**
 * The documents earlier turn ends in this checkout named as unlinked and none has seen linked, and
 * those of them a turn was told of. Only the told ones are not asked about again.
 */
export function documentsUnlinkedBefore(
  sets: readonly DocumentFreshnessSuspicionSetV1[],
  checkoutDigest: string,
): { named: Set<string>; told: Set<string> } {
  const here = sets.filter((set) => set.checkoutDigest === checkoutDigest);
  return {
    named: new Set(here.flatMap(documentsNamedUnlinked)),
    told: new Set(here.flatMap((set) => set.unlinkedDocuments ?? [])),
  };
}

/** `set` without the documents of `linked` among those it named. */
export const withoutLinked = (
  set: DocumentFreshnessSuspicionSetV1,
  linked: ReadonlySet<string>,
): DocumentFreshnessSuspicionSetV1 => {
  if (!documentsNamedUnlinked(set).some((path) => linked.has(path))) return set;
  const { unlinkedDocuments = [], unlinkedUntoldDocuments = [], ...rest } = set;
  const still = (paths: readonly string[]) => paths.filter((path) => !linked.has(path));
  return {
    ...rest,
    ...keptUnlinkedDocuments(still(unlinkedDocuments)),
    ...keptUntoldDocuments(still(unlinkedUntoldDocuments)),
  };
};

/** Takes the documents something links now, or that are gone, out of this checkout's sets. */
export function withoutLinkedDocuments(
  sets: readonly DocumentFreshnessSuspicionSetV1[],
  checkoutDigest: string,
  linked: ReadonlySet<string>,
): DocumentFreshnessSuspicionSetV1[] {
  return sets.map((set) =>
    set.checkoutDigest === checkoutDigest ? withoutLinked(set, linked) : set,
  );
}

/**
 * Of the documents `set` named, those something links now or that are gone, after bringing the web to
 * what the turn wrote since. A look that fails finds none, so the names stay for the next one.
 */
export async function linkedSinceNamed(
  root: string,
  set: DocumentFreshnessSuspicionSetV1,
  input: { now: Date; deadlineAt: number | undefined },
): Promise<Set<string>> {
  const named = documentsNamedUnlinked(set);
  if (named.length === 0) return new Set();
  try {
    const change = { changedPaths: [], deletedPaths: [] };
    const refreshed = await refreshRelationWebOfChange(root, { ...input, change });
    if ("failure" in refreshed) return new Set();
    const still = new Set(unlinkedDocuments(root, named));
    return new Set(named.filter((path) => !still.has(path)));
  } catch {
    return new Set();
  }
}

/**
 * `set` once its line was delivered, which listed `listed`. Those it only counted leave the set: no
 * later prompt tells of them, and a turn that writes one is asked as about any unlinked document.
 */
export function withUnlinkedTold(
  { unlinkedDocuments = [], unlinkedUntoldDocuments = [], ...set }: DocumentFreshnessSuspicionSetV1,
  listed: ReadonlySet<string>,
  now: Date,
): DocumentFreshnessSuspicionSetV1 {
  const heard = unlinkedUntoldDocuments.filter((path) => listed.has(path));
  return {
    ...set,
    ...keptUnlinkedDocuments([...unlinkedDocuments, ...heard]),
    unlinkedToldAt: now.toISOString(),
  };
}

/** What a set keeps of the documents its turn's notice was about: only those it listed were told. */
export function keptOfUnlinkedNotice(paths: readonly string[]) {
  const { listed, counted } = splitByUnlinkedNotice(paths);
  return { ...keptUnlinkedDocuments(listed), ...keptUntoldDocuments(counted) };
}

/** What a set keeps of the documents a turn was told of. */
export const keptUnlinkedDocuments = (paths: readonly string[]) =>
  paths.length === 0 ? {} : { unlinkedDocuments: paths.slice(0, MAXIMUM_SUSPECT_DOCUMENTS) };

/** What a set keeps of the documents no turn was told of yet. */
export const keptUntoldDocuments = (paths: readonly string[]) =>
  paths.length === 0 ? {} : { unlinkedUntoldDocuments: paths.slice(0, MAXIMUM_SUSPECT_DOCUMENTS) };
