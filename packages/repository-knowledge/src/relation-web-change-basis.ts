// What a stored relation web must carry for the next refresh to look only at what changed since.
import type { DatabaseSync } from "node:sqlite";

import type { DecisionTaxonomy } from "@lervo/project";

import { canonicalJson, sha256 } from "./integrity.js";
import { RELATION_WEB_EXTRACTOR_VERSION } from "./relation-web-model.js";
import { rows, text } from "./relation-web-store-rows.js";

/** Above this many paths a full build costs about the same, and it needs no basis. */
export const MAXIMUM_CHANGED_PATHS = 1_000;

const META_KEY = "changeBasis";

export interface RelationWebChangeBasis {
  extractorVersion: number;
  /** The document layout every stored role and archive scope was decided with. */
  layout: string;
  /**
   * Paths Git will not name again when they change back: those that differed from the commit, the
   * documents and package manifests whose file changed too recently to vouch for what was read, and
   * links, whose target can change while the link does not.
   */
  recheck: readonly string[];
}

/** A digest of the layout, so that a changed one classifies every document again. */
export function relationLayoutDigest(taxonomy: DecisionTaxonomy): string {
  return sha256(canonicalJson(taxonomy));
}

/** Null when the next refresh has to look at every file anyway. */
export function relationWebChangeBasis(
  layout: string,
  recheck: Iterable<string>,
): RelationWebChangeBasis | null {
  const paths = [...new Set(recheck)].sort();
  return paths.length > MAXIMUM_CHANGED_PATHS
    ? null
    : { extractorVersion: RELATION_WEB_EXTRACTOR_VERSION, layout, recheck: paths };
}

interface StoredBasisRow {
  builtAt: string;
  observedRevision: string;
  basis: RelationWebChangeBasis;
}

export interface StoredChangeBasis {
  /** The stored row itself: while it is there unchanged, so is the web it was read with. */
  token: string;
  revision: string;
  basis: RelationWebChangeBasis;
}

function metaValue(database: DatabaseSync, key: string): string | null {
  const [row] = rows(
    database,
    "SELECT value FROM meta WHERE key IN (SELECT value FROM json_each(?))",
    [key],
  );
  return row === undefined ? null : text(row, "value");
}

/**
 * The basis of the stored web, or null when it has none. A release that keeps no basis leaves the
 * old one in place but writes its own time and revision, so both must still be the stored ones.
 */
export function storedChangeBasis(database: DatabaseSync): StoredChangeBasis | null {
  const token = metaValue(database, META_KEY);
  if (token === null) return null;
  const stored = JSON.parse(token) as StoredBasisRow;
  return stored.observedRevision === metaValue(database, "observedRevision") &&
    stored.builtAt === metaValue(database, "builtAt")
    ? { token, revision: stored.observedRevision, basis: stored.basis }
    : null;
}

/** Stores the revision and time of a web with its basis; a web without either has none. */
export function updateStoredBuild(
  database: DatabaseSync,
  build: { observedRevision: string | null; builtAt: string; basis: RelationWebChangeBasis | null },
): void {
  const { observedRevision, builtAt, basis } = build;
  const meta = database.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)");
  meta.run("observedRevision", observedRevision ?? "");
  meta.run("builtAt", builtAt);
  if (basis === null || observedRevision === null)
    database.prepare("DELETE FROM meta WHERE key = ?").run(META_KEY);
  else
    meta.run(
      META_KEY,
      JSON.stringify({ builtAt, observedRevision, basis } satisfies StoredBasisRow),
    );
}
