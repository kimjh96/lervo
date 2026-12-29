// ADR-0551: the link web of a checkout, answered from the rows its relation web store keeps.
import { readdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { readLinkFindings, type StoredLinkFindings } from "./link-web-store.js";
import { readMissingBacklinks, type MissingBacklink } from "./missing-backlink-store.js";
import {
  refreshRelationWebOfChange,
  type RelationWebRefreshFailure,
} from "./relation-web-change-refresh.js";
import { storedDerivedBasis } from "./relation-web-derived-basis.js";
import { refreshRelationWeb } from "./relation-web-refresh.js";
import { storedBuild } from "./relation-web-store-meta.js";
import { readStoredRelationWeb, RELATION_WEB_STATE_PATH } from "./relation-web-store-schema.js";

/** How many of each finding are named; every count is whole. */
const SAMPLE = 16;
/**
 * How long a refresh from Git's own status is trusted before every file is looked at again. Git
 * does not name a tracked file it was told to assume unchanged or to skip, nor one that a changed
 * exclude file outside the checkout lists or hides.
 */
const WHOLE_LOOK_MS = 60 * 60_000;

export interface RepositoryLinkWeb extends StoredLinkFindings {
  /** When the stored web was last brought to the checkout; a look that finds no change keeps it. */
  observedAt: string;
  missingBacklinkCount: number;
  missingBacklinks: MissingBacklink[];
  /** Why the record folders are the last known ones, or none; absent when they were read. */
  recordRootsUnread?: string;
}

/** The files beside the store that an earlier release answered from; nothing reads either now. */
const SUPERSEDED_STATE = new Set(["link-web.json", "governing-index.json"]);

/** Removes the superseded files. A folder of that name is not what a release wrote, so it stays. */
async function removeSupersededState(store: string): Promise<void> {
  const folder = dirname(store);
  for (const entry of await readdir(folder, { withFileTypes: true }))
    if (entry.isFile() && SUPERSEDED_STATE.has(entry.name))
      await rm(join(folder, entry.name), { force: true });
}

const readLinkWeb = (store: string): RepositoryLinkWeb | null =>
  readStoredRelationWeb(store, (database) => {
    const basis = storedDerivedBasis(database);
    const { builtAt } = storedBuild(database);
    if (basis === null || builtAt === null) return null;
    const { count, first } = readMissingBacklinks(database, SAMPLE);
    return {
      observedAt: builtAt,
      ...readLinkFindings(database, SAMPLE),
      missingBacklinkCount: count,
      missingBacklinks: first,
      ...(basis.recordRootsUnread === undefined
        ? {}
        : { recordRootsUnread: basis.recordRootsUnread }),
    };
  });

/** Whether every file has to be looked at: none was yet, or the last time is too long ago. */
function wholeLookDue(store: string, now: Date): boolean {
  const basis = readStoredRelationWeb(store, storedDerivedBasis);
  // A clock that was put back makes the last time lie ahead, which says as little.
  return basis === null || Math.abs(now.getTime() - Date.parse(basis.wholeAt)) >= WHOLE_LOOK_MS;
}

/**
 * Brings the stored web of the checkout at `root` to its files, and says what its links hold.
 * Untracked but not ignored Markdown counts, so a new document is linked before it is committed.
 * `now` is a time no later than this call. A refresh that fails gives the reason, and no count:
 * those stored are of the documents before the change.
 */
export async function refreshRepositoryLinkWeb(
  root: string,
  now: Date,
): Promise<RepositoryLinkWeb | RelationWebRefreshFailure> {
  const store = resolve(root, RELATION_WEB_STATE_PATH);
  if (wholeLookDue(store, now)) {
    const whole = await refreshRelationWeb(root, { commands: "stored", now });
    if (whole.status !== "current") return { failure: whole.message };
    await removeSupersededState(store);
  } else {
    const part = await refreshRelationWebOfChange(root, {
      now,
      change: { changedPaths: [], deletedPaths: [] },
    });
    if ("failure" in part) return part;
  }
  return readLinkWeb(store) ?? { failure: "The stored relation web does not say what it links." };
}
