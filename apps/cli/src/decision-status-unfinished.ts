// ADR-0995: the branch checks a push or a merge went on without. Each is one file under the
// checkout's Git directory, which is not repository content, named by the commit it was about, so
// the turn's Stop and `lervo knowledge decisions` can make the same check later.
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";
import type { CheckoutRange } from "@lervo/repository-knowledge-runtime";

import { gitMarkerPath, markerGone } from "./git-directory-markers.js";

const MARKERS = "decision-status-unfinished";
/** The name of a check whose commits Git could not say. */
const NO_COMMIT = "unknown";
const MARKER_FILE = /^(?:[0-9a-f]{40,64}|unknown)\.json$/u;

const FAILURE_CODES = ["decision_status_timeout", "decision_status_unreadable"] as const;
export type DecisionStatusFailureCode = (typeof FAILURE_CODES)[number];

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

/** A kept check whose file does not hold one. */
export interface UnreadableStatusCheck {
  path: string;
  reason: string;
}

function isRange(value: unknown): value is CheckoutRange {
  const { base, head } = (value ?? {}) as Partial<CheckoutRange>;
  return typeof base === "string" && typeof head === "string";
}

/** The check a file holds; it throws when the text is anything else. */
function statusCheck(text: string): UnfinishedStatusCheck {
  const value = (JSON.parse(text) ?? {}) as Partial<UnfinishedStatusCheck>;
  const { at, code, reason, range, told } = value;
  if (
    typeof at !== "string" ||
    !FAILURE_CODES.some((known) => known === code) ||
    typeof reason !== "string" ||
    (range !== null && !isRange(range)) ||
    typeof told !== "boolean"
  )
    throw new Error("The file holds no branch check.");
  return value as UnfinishedStatusCheck;
}

const markerName = (range: CheckoutRange | null) => `${range?.head ?? NO_COMMIT}.json`;

/** Keeps a check for later; one kept about the same commit is replaced. */
export async function keepUnfinishedStatusCheck(
  checkout: string,
  check: UnfinishedStatusCheck,
): Promise<void> {
  const directory = await gitMarkerPath(checkout, MARKERS);
  if (directory === null) throw new Error("The checkout has no Git directory.");
  const path = resolve(directory, markerName(check.range));
  await mkdir(dirname(path), { recursive: true });
  const draft = `${path}.${process.pid}.${randomBytes(8).toString("hex")}`;
  await writeFile(draft, `${JSON.stringify(check)}\n`, { mode: 0o600 });
  await rename(draft, path);
}

/** Forgets the check about that commit. */
export async function endUnfinishedStatusCheck(
  checkout: string,
  range: CheckoutRange | null,
): Promise<void> {
  const directory = await gitMarkerPath(checkout, MARKERS);
  if (directory !== null) await rm(resolve(directory, markerName(range)), { force: true });
}

/** Removes a file that holds no check, whatever stands at its path. */
export async function dropUnreadableStatusCheck({ path }: UnreadableStatusCheck): Promise<void> {
  await rm(path, { recursive: true, force: true });
}

/**
 * Every check kept in this checkout, the oldest first, and apart from them the files that hold
 * none, so that one of these stops no other check. A project without Git keeps none.
 */
export async function unfinishedStatusChecks(
  checkout: string,
): Promise<{ checks: UnfinishedStatusCheck[]; unreadable: UnreadableStatusCheck[] }> {
  const checks: UnfinishedStatusCheck[] = [];
  const unreadable: UnreadableStatusCheck[] = [];
  const directory = await gitMarkerPath(checkout, MARKERS);
  if (directory === null) return { checks, unreadable };
  const names = (await readdir(directory).catch(markerGone)) ?? [];
  await Promise.all(
    names
      .filter((name) => MARKER_FILE.test(name))
      .map(async (name) => {
        const path = resolve(directory, name);
        try {
          const text = await readFile(path, "utf8").catch(markerGone);
          if (text !== null) checks.push(statusCheck(text));
        } catch (error) {
          unreadable.push({ path, reason: error instanceof Error ? error.message : String(error) });
        }
      }),
  );
  checks.sort((one, other) => inOneOrder(one.at, other.at));
  unreadable.sort((one, other) => inOneOrder(one.path, other.path));
  return { checks, unreadable };
}
