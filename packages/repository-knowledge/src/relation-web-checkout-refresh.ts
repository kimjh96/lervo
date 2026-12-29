// ADR-1069: brings the stored relation web to its checkout, and decides when what Git says changed
// is enough for that. Every caller that names no change of its own refreshes through here.
import { readdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import {
  refreshRelationWebOfChange,
  type RelationWebRefreshFailure,
} from "./relation-web-change-refresh.js";
import { storedDerivedBasis } from "./relation-web-derived-basis.js";
import { refreshRelationWeb } from "./relation-web-refresh.js";
import { readStoredRelationWeb, RELATION_WEB_STATE_PATH } from "./relation-web-store-schema.js";

/**
 * How long a refresh from Git's own status is trusted before every file is looked at again. Git
 * does not name a tracked file it was told to assume unchanged or to skip, nor one that a changed
 * exclude file outside the checkout lists or hides.
 */
const WHOLE_LOOK_MS = 60 * 60_000;

/** Whether every file has to be looked at: none was yet, or the last time is too long ago. */
function wholeLookDue(store: string, now: Date): boolean {
  const basis = readStoredRelationWeb(store, storedDerivedBasis);
  // A clock that was put back makes the last time lie ahead, which says as little.
  return basis === null || Math.abs(now.getTime() - Date.parse(basis.wholeAt)) >= WHOLE_LOOK_MS;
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

async function refreshWhole(
  root: string,
  store: string,
  now: Date,
): Promise<RelationWebRefreshFailure | null> {
  const whole = await refreshRelationWeb(root, { commands: "stored", now });
  if (whole.status !== "current") return { failure: whole.message };
  try {
    await removeSupersededState(store);
    return null;
  } catch (error) {
    return { failure: error instanceof Error ? error.message : String(error) };
  }
}

/** Brings the stored web to the checkout. A refresh that fails says why; null means it is there. */
export async function refreshRelationWebOfCheckout(
  root: string,
  now: Date,
): Promise<RelationWebRefreshFailure | null> {
  const store = resolve(root, RELATION_WEB_STATE_PATH);
  if (wholeLookDue(store, now)) return refreshWhole(root, store, now);
  const change = { changedPaths: [], deletedPaths: [] };
  const part = await refreshRelationWebOfChange(root, { now, change });
  return "failure" in part ? part : null;
}
