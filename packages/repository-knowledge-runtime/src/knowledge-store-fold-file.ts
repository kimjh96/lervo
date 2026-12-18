// A store's ledger fold, kept in a file beside the store so a new process folds on from it instead
// of from the store's first event (pli_6867c925). The Git-hook gate, every command, and every hook
// the context server does not serve start a process that reads the ledger once; folding a long
// store's whole history each time cost a quarter of the gate's time and pushed it past its watchdog
// under load. The file's form, and why a foreign or stale file is only ignored, is kept-fold-file's.
import { join } from "node:path";

import {
  KNOWLEDGE_STORE_FOLD_MODULES,
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";

import {
  noteKeptFoldWrite,
  readKeptFoldFile,
  readKeptFoldNote,
  writeKeptFoldFile,
  type KeptFoldNote,
} from "./kept-fold-file.js";

/** The file beside the store, private to this host's user. */
const LEDGER_FOLD_FILE = join("ledger", "fold.json");
/** Why the last fold was not kept, outside the fold's directory, which may be what refused it. */
const LEDGER_FOLD_NOTE = "ledger-fold-unkept.json";

/** A fold of a store's ledger events up to the one at `seq`, whose hash is `eventHash`. */
interface KeptLedgerFold {
  ledger: KnowledgeStoreLedger;
  seq: number;
  eventHash: string | null;
}

function ledgerFoldPath(storeDirectory: string): string {
  return join(storeDirectory, LEDGER_FOLD_FILE);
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

function foldOf(
  file: Record<string, unknown>,
  ledger: Record<string, unknown>,
): KeptLedgerFold | null {
  if (
    !Number.isSafeInteger(file.seq) ||
    (file.seq as number) < 1 ||
    typeof file.eventHash !== "string" ||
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
  const kept = readKeptFoldFile(ledgerFoldPath(storeDirectory), KNOWLEDGE_STORE_FOLD_MODULES);
  return kept === null ? null : foldOf(kept.fields, kept.ledger);
}

/**
 * Keeps `fold` beside the store at `storeDirectory`, or notes why it could not beside the store
 * (see writeKeptFoldFile); false when it could not.
 */
export function writeLedgerFoldFile(storeDirectory: string, fold: KeptLedgerFold): boolean {
  if (fold.seq < 1 || fold.eventHash === null) return false;
  const write = writeKeptFoldFile(
    ledgerFoldPath(storeDirectory),
    KNOWLEDGE_STORE_FOLD_MODULES,
    { seq: fold.seq, eventHash: fold.eventHash },
    fold.ledger,
  );
  noteKeptFoldWrite(join(storeDirectory, LEDGER_FOLD_NOTE), write, fold.seq);
  return write === "kept";
}

/**
 * Why the last fold of the store at `storeDirectory` was not kept beside it: `null` when the last
 * was kept or none was tried, `unknown` when the note does not read.
 */
export function readKnowledgeStoreFoldNote(
  storeDirectory: string,
): KeptFoldNote | "unknown" | null {
  return readKeptFoldNote(join(storeDirectory, LEDGER_FOLD_NOTE));
}
