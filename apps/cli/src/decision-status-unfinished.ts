// ADR-0990: the branch checks a push or a merge went on without. Each is one file under the
// checkout's Git directory, which is not repository content, named by the commit it was about, so
// the turn's Stop and `lervo knowledge decisions` can make the same check later.
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import type { CheckoutRange } from "@lervo/repository-knowledge-runtime";

import { gitMarkerPath, markerGone } from "./git-directory-markers.js";

const MARKERS = "decision-status-unfinished";
/** The name of a check whose commits Git could not say. */
const NO_COMMIT = "unknown";
/** How many a checkout keeps. One that can never be made would otherwise stay for every push. */
const UNFINISHED_STATUS_CHECKS_KEPT = 20;
const MARKER_FILE = /^(?:[0-9a-f]{40,64}|unknown)\.json$/u;

export type DecisionStatusFailureCode = "decision_status_timeout" | "decision_status_unreadable";

export interface UnfinishedStatusCheck {
  /** When the push or the merge went on without it. */
  at: string;
  code: DecisionStatusFailureCode;
  reason: string;
  /** The commits to compare, or null when Git could not name them; then the checkout's own are. */
  range: CheckoutRange | null;
  /** A Stop tried it again and said that it failed once more. */
  told: boolean;
}

async function markersDirectory(checkout: string): Promise<string> {
  const directory = await gitMarkerPath(checkout, MARKERS);
  if (directory === null) throw new Error("The checkout has no Git directory.");
  return directory;
}

const markerName = (range: CheckoutRange | null) => `${range?.head ?? NO_COMMIT}.json`;

/**
 * Keeps a check for later; one kept about the same commit is replaced. Past the limit the oldest
 * are dropped, and they are returned so that the caller can say so.
 */
export async function keepUnfinishedStatusCheck(
  checkout: string,
  check: UnfinishedStatusCheck,
): Promise<UnfinishedStatusCheck[]> {
  const path = resolve(await markersDirectory(checkout), markerName(check.range));
  await mkdir(dirname(path), { recursive: true });
  const draft = `${path}.${process.pid}.${randomBytes(8).toString("hex")}`;
  await writeFile(draft, `${JSON.stringify(check)}\n`, { mode: 0o600 });
  await rename(draft, path);
  const dropped = (await unfinishedStatusChecks(checkout)).slice(0, -UNFINISHED_STATUS_CHECKS_KEPT);
  await Promise.all(dropped.map(({ range }) => endUnfinishedStatusCheck(checkout, range)));
  return dropped;
}

/** Forgets the check about that commit. */
export async function endUnfinishedStatusCheck(
  checkout: string,
  range: CheckoutRange | null,
): Promise<void> {
  await rm(resolve(await markersDirectory(checkout), markerName(range)), { force: true });
}

/** Every check kept in this checkout, the oldest first. One that cannot be read rejects. */
export async function unfinishedStatusChecks(checkout: string): Promise<UnfinishedStatusCheck[]> {
  const directory = await markersDirectory(checkout);
  const names = (await readdir(directory).catch(markerGone)) ?? [];
  const texts = await Promise.all(
    names
      .filter((name) => MARKER_FILE.test(name))
      .map((name) => readFile(resolve(directory, name), "utf8").catch(markerGone)),
  );
  return texts
    .flatMap((text) => (text === null ? [] : [JSON.parse(text) as UnfinishedStatusCheck]))
    .sort((one, other) => one.at.localeCompare(other.at));
}
