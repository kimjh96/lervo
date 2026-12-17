// A ledger fold kept in a file beside its store, so a new process folds on from it instead of from
// the store's first event: the knowledge store's ledger (pli_6867c925) and the work ledger
// (pli_c7df2503). Each file is a rebuildable projection of its store (invariant 4): a missing,
// unreadable, or foreign file is ignored, and its reader checks the event the fold ends at against
// the store before it folds on, so a file the store's history no longer matches is folded again
// from the start. This module owns the file's form only; what a fold holds is its reader's.
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Bounds the read; a fold past this is folded from the store instead. */
const MAXIMUM_BYTES = 64 * 1024 * 1024;
/** A Map in the file, which JSON has no form for. */
const MAP_TAG = "$map";
/** A Set in the file, which JSON has no form for either. */
const SET_TAG = "$set";
/** 2 tags only the ledger's own fields; 1 tagged a Map at any depth. */
const SCHEMA_VERSION = 2;

const identities = new Map<string, string | null>();

/**
 * The code that folds: each of `modules`' path, size, inode, and modification time. A fold is
 * reused only by the code that made it, so an install of another release or a rebuild of a fold
 * module folds the store again. Their stat, not their bytes, keeps the check cheap: the installed
 * bundle that holds them is megabytes, and a new file at any of them has a new inode. `null` when a
 * module is not a file, and no fold is kept.
 */
function foldCodeIdentity(modules: readonly string[]): string | null {
  const key = modules.join("\0");
  const known = identities.get(key);
  if (known !== undefined) return known;
  let identity: string | null;
  try {
    const hash = createHash("sha256");
    for (const url of new Set(modules)) {
      const path = fileURLToPath(url);
      const stat = statSync(path);
      hash.update(`${path}\0${stat.size}\0${stat.ino}\0${stat.mtimeMs}\0`);
    }
    identity = `sha256:${hash.digest("hex")}`;
  } catch {
    identity = null;
  }
  identities.set(key, identity);
  return identity;
}

/** A ledger's own Maps and Sets as tagged arrays, the one level a fold file tags. */
function encodeLedger(ledger: object): Record<string, unknown> {
  const encoded: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(ledger))
    encoded[field] =
      value instanceof Map
        ? { [MAP_TAG]: [...(value as Map<unknown, unknown>)] }
        : value instanceof Set
          ? { [SET_TAG]: [...(value as Set<unknown>)] }
          : value;
  return encoded;
}

/**
 * Refuses any value JSON would flatten below the ledger's own fields, so a fold file never loses
 * what a fold holds and its reader tags only one level: a reviver over every value of a ledger of
 * 3,607 records tripled the parse (pli_c7df2503).
 */
function refuseFlattened(_key: string, value: unknown): unknown {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null)
      throw new TypeError("A ledger fold holds a value the fold file cannot keep.");
  }
  return value;
}

function decodeLedger(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const ledger: Record<string, unknown> = {};
  for (const [field, kept] of Object.entries(value)) {
    const tag = typeof kept === "object" && kept !== null ? Object.keys(kept) : [];
    const tagged = tag.length === 1 ? (kept as Record<string, unknown>)[tag[0]!] : undefined;
    if (tag[0] === SET_TAG && Array.isArray(tagged)) ledger[field] = new Set(tagged);
    else if (tag[0] === MAP_TAG && Array.isArray(tagged)) {
      if (!tagged.every((entry) => Array.isArray(entry) && entry.length === 2)) return null;
      ledger[field] = new Map(tagged as [unknown, unknown][]);
    } else ledger[field] = kept;
  }
  return ledger;
}

/**
 * The fields kept at `path` and the ledger among them, its Maps and Sets restored, or `null` when no
 * file there holds a fold the code of `modules` made. The caller checks what they hold, and the fold
 * against its store, before it folds on from it.
 */
export function readKeptFoldFile(
  path: string,
  modules: readonly string[],
): { readonly fields: Record<string, unknown>; readonly ledger: Record<string, unknown> } | null {
  const code = foldCodeIdentity(modules);
  if (code === null) return null;
  let descriptor: number;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.size > MAXIMUM_BYTES) return null;
    const fields = JSON.parse(readFileSync(descriptor, "utf8")) as Record<string, unknown> | null;
    if (fields?.schemaVersion !== SCHEMA_VERSION || fields.code !== code) return null;
    const ledger = decodeLedger(fields.ledger);
    return ledger === null ? null : { fields, ledger };
  } catch {
    return null;
  } finally {
    closeSync(descriptor);
  }
}

/**
 * Keeps `fields` and `ledger` at `path`, owner-only and atomically: a temporary file renamed over the last one,
 * so a reader sees one whole fold or the last. Two writers race only to leave one of two folds the
 * store held, and a reader checks either against the store. A fold that cannot be kept is left to
 * the next reader to fold again, so a failure here changes no read; it answers false.
 */
export function writeKeptFoldFile(
  path: string,
  modules: readonly string[],
  fields: Record<string, unknown>,
  ledger: object,
): boolean {
  const code = foldCodeIdentity(modules);
  if (code === null) return false;
  const directory = dirname(path);
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  try {
    const content = JSON.stringify(
      { ...fields, schemaVersion: SCHEMA_VERSION, code, ledger: encodeLedger(ledger) },
      refuseFlattened,
    );
    if (Buffer.byteLength(content) > MAXIMUM_BYTES) return false;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    writeFileSync(temporary, content, { mode: 0o600, flag: "wx" });
    renameSync(temporary, path);
    return true;
  } catch {
    rmSync(temporary, { force: true });
    return false;
  }
}
