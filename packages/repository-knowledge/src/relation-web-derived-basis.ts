// What the rows derived from the stored web were derived with, and the stored build they belong to.
import type { DatabaseSync } from "node:sqlite";

import { storedBuild, storedMeta, storeMeta, type StoredBuild } from "./relation-web-store-meta.js";

/**
 * Changes whenever the same web would give other derived rows, so they are derived again: the rule
 * for which documents govern, which links are broken, or which amendments are not named back.
 */
const DERIVED_RULE_VERSION = 1;
const META_KEY = "derivedBasis";

export interface DerivedBasis {
  /** The folders whose documents are records (ADR-1023); null when they were never known. */
  recordRoots: readonly string[] | null;
  /** Why `recordRoots` are the last known ones; absent when this build read them. */
  recordRootsUnread?: string;
  /** When every file was last looked at, which finds what Git's own status does not tell. */
  wholeAt: string;
}

interface StoredDerivedBasis extends StoredBuild {
  ruleVersion: number;
  basis: DerivedBasis;
}

/** What `value` holds, or null when it is no JSON: rows of an unknown basis are derived again. */
function basisIn(value: string): StoredDerivedBasis | null {
  try {
    return JSON.parse(value) as StoredDerivedBasis | null;
  } catch {
    return null;
  }
}

/**
 * The basis of the derived rows, or null when they are not those of the stored web: an earlier
 * release writes its own time and revision with the web and leaves the derived rows as they were.
 */
export function storedDerivedBasis(database: DatabaseSync): DerivedBasis | null {
  const value = storedMeta(database, META_KEY);
  if (value === null) return null;
  const stored = basisIn(value);
  const build = storedBuild(database);
  return stored?.ruleVersion === DERIVED_RULE_VERSION &&
    stored.builtAt === build.builtAt &&
    stored.observedRevision === build.observedRevision
    ? stored.basis
    : null;
}

/** Binds the derived rows to the stored build; null says that they are not those of its web. */
export function storeDerivedBasis(database: DatabaseSync, basis: DerivedBasis | null): void {
  storeMeta(
    database,
    META_KEY,
    basis === null
      ? null
      : JSON.stringify({
          ...storedBuild(database),
          ruleVersion: DERIVED_RULE_VERSION,
          basis,
        } satisfies StoredDerivedBasis),
  );
}
