// A store's ledger fold, kept in a file beside the store so a new process folds on from it instead
// of from the store's first event (pli_6867c925). The Git-hook gate, every command, and every hook
// the context server does not serve start a process that reads the ledger once; folding a long
// store's whole history each time cost a quarter of the gate's time and pushed it past its watchdog
// under load. The file is a rebuildable projection of
// the store (invariant 4): a missing, unreadable, or foreign file is ignored, and the reader checks
// the event the fold ends at against the store before it folds on, as it does for a fold it kept in
// memory, so a file the store's history no longer matches is folded again from the start.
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

import {
  KNOWLEDGE_STORE_FOLD_MODULES,
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";

/** The file beside the store, private to this host's user. */
export const LEDGER_FOLD_FILE = join("ledger", "fold.json");
/** Bounds the read; a fold past this is folded from the store instead. */
const MAXIMUM_BYTES = 64 * 1024 * 1024;
/** A Map in the file, which JSON has no form for. */
const MAP_TAG = "$map";

/** A fold of a store's ledger events up to the one at `seq`, whose hash is `eventHash`. */
export interface KeptLedgerFold {
  ledger: KnowledgeStoreLedger;
  seq: number;
  eventHash: string | null;
}

export function ledgerFoldPath(storeDirectory: string): string {
  return join(storeDirectory, LEDGER_FOLD_FILE);
}

let identity: string | null | undefined;

/**
 * The code that folds: each fold module's path, size, inode, and modification time. A fold is
 * reused only by the code that made it, so an install of another release or a rebuild of a fold
 * module folds the store again. Their stat, not their bytes, keeps the check cheap: the installed
 * bundle that holds them is megabytes, and a new file at any of them has a new inode. `null` when a
 * module is not a file, and no fold is kept.
 */
function foldCodeIdentity(): string | null {
  if (identity !== undefined) return identity;
  try {
    const hash = createHash("sha256");
    for (const url of new Set(KNOWLEDGE_STORE_FOLD_MODULES)) {
      const path = fileURLToPath(url);
      const stat = statSync(path);
      hash.update(`${path}\0${stat.size}\0${stat.ino}\0${stat.mtimeMs}\0`);
    }
    identity = `sha256:${hash.digest("hex")}`;
  } catch {
    identity = null;
  }
  return identity;
}

/** Writes each Map as `{ "$map": entries }`; refuses any other kind of object JSON would flatten. */
function encode(_key: string, value: unknown): unknown {
  if (value instanceof Map) return { [MAP_TAG]: [...(value as Map<unknown, unknown>)] };
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null)
      throw new TypeError("A ledger fold holds a value the fold file cannot keep.");
  }
  return value;
}

function decode(_key: string, value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const keys = Object.keys(value);
  const entries = (value as Record<string, unknown>)[MAP_TAG];
  if (keys.length !== 1 || keys[0] !== MAP_TAG || !Array.isArray(entries)) return value;
  if (!entries.every((entry) => Array.isArray(entry) && entry.length === 2))
    throw new TypeError("A ledger fold file holds an invalid map.");
  return new Map(entries as [unknown, unknown][]);
}

/** The Map fields of a ledger; a file without any of them as a Map is not a fold. */
const LEDGER_MAPS = [
  "items",
  "history",
  "requestVersions",
  "conflicts",
  "acknowledgements",
  "authorities",
  "migrations",
  "appliedPlans",
] as const satisfies readonly (keyof KnowledgeStoreLedger)[];

function foldOf(value: unknown, code: string): KeptLedgerFold | null {
  const file = value as Record<string, unknown> | null;
  const ledger = file?.ledger as Record<string, unknown> | null | undefined;
  if (
    file?.schemaVersion !== 1 ||
    file.code !== code ||
    !Number.isSafeInteger(file.seq) ||
    (file.seq as number) < 1 ||
    typeof file.eventHash !== "string" ||
    typeof ledger !== "object" ||
    ledger === null ||
    !Number.isSafeInteger(ledger.version) ||
    typeof ledger.manifestDigest !== "string" ||
    typeof ledger.ruleSetDigest !== "string" ||
    !Array.isArray(ledger.versions) ||
    !LEDGER_MAPS.every((field) => ledger[field] instanceof Map)
  )
    return null;
  return {
    ledger: ledger as unknown as KnowledgeStoreLedger,
    seq: file.seq as number,
    eventHash: file.eventHash,
  };
}

/**
 * The fold kept beside the store at `storeDirectory`, or `null` when there is none this code made.
 * The caller checks it against the store before it folds on from it.
 */
export function readLedgerFoldFile(storeDirectory: string): KeptLedgerFold | null {
  const code = foldCodeIdentity();
  if (code === null) return null;
  let descriptor: number;
  try {
    descriptor = openSync(
      ledgerFoldPath(storeDirectory),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.size > MAXIMUM_BYTES) return null;
    return foldOf(JSON.parse(readFileSync(descriptor, "utf8"), decode), code);
  } catch {
    return null;
  } finally {
    closeSync(descriptor);
  }
}

/**
 * Keeps `fold` beside the store at `storeDirectory`, owner-only and atomically: a temporary file
 * renamed over the last one, so a reader sees one whole fold or the last. Two writers race only to
 * leave one of two folds the store held, and a reader checks either against the store. A fold that
 * cannot be kept is left to the next reader to fold again, so a failure here changes no read.
 */
export function writeLedgerFoldFile(storeDirectory: string, fold: KeptLedgerFold): boolean {
  const code = foldCodeIdentity();
  if (code === null || fold.seq < 1 || fold.eventHash === null) return false;
  const target = ledgerFoldPath(storeDirectory);
  const directory = dirname(target);
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  try {
    const content = JSON.stringify(
      { schemaVersion: 1, code, seq: fold.seq, eventHash: fold.eventHash, ledger: fold.ledger },
      encode,
    );
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    writeFileSync(temporary, content, { mode: 0o600, flag: "wx" });
    renameSync(temporary, target);
    return true;
  } catch {
    rmSync(temporary, { force: true });
    return false;
  }
}
