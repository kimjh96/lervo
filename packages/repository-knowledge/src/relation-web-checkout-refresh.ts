// ADR-1069: brings the stored relation web to its checkout, and decides when what Git says changed
// is enough for that. Every caller that names no change of its own refreshes through here.
import { resolve } from "node:path";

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

/** Refreshes the stored web, and says whether this looked at every file or at what Git names. */
export async function refreshRelationWebOfCheckout(
  root: string,
  now: Date,
): Promise<{ looked: "whole" | "change" } | RelationWebRefreshFailure> {
  if (wholeLookDue(resolve(root, RELATION_WEB_STATE_PATH), now)) {
    const whole = await refreshRelationWeb(root, { commands: "stored", now });
    return whole.status === "current" ? { looked: "whole" } : { failure: whole.message };
  }
  const change = { changedPaths: [], deletedPaths: [] };
  const part = await refreshRelationWebOfChange(root, { now, change });
  return "failure" in part ? part : { looked: "change" };
}
