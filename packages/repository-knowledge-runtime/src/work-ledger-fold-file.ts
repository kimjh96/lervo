// A store's work ledger fold, kept in a file beside the store so a new process folds on from it
// instead of from the store's first work event (pli_c7df2503). Every `lervo work` command, wait
// runner, and hook the context server does not serve starts a process that reads the ledger; on
// 2026-12-17 folding the owner's 44,867 work events took 11 to 42 s of each `lervo work next`. The
// file's form, and why a foreign or stale file is only ignored, is kept-fold-file's.
import { join } from "node:path";

import {
  EMPTY_WORK_LEDGER,
  WORK_LEDGER_FOLD_MODULES,
  type WorkLedger,
} from "@lervo/repository-knowledge";

import {
  noteKeptFoldWrite,
  readKeptFoldFile,
  readKeptFoldNote,
  writeKeptFoldFile,
  type KeptFoldNote,
  type KeptFoldWrite,
} from "./kept-fold-file.js";

/** The file beside the store's events, private to this host's user. */
const WORK_LEDGER_FOLD_FILE = join("work-ledger", "fold.json");
/** Why the last fold was not kept, outside the fold's directory, which may be what refused it. */
const WORK_LEDGER_FOLD_NOTE = "work-ledger-fold-unkept.json";

/** A fold of a store's work events up to the one at `seq`, named by its ID and hash. */
export interface KeptWorkLedgerFold {
  readonly ledger: WorkLedger;
  readonly seq: number;
  readonly eventId: string;
  readonly eventHash: string;
}

function foldPath(dataDirectory: string): string {
  return join(dataDirectory, WORK_LEDGER_FOLD_FILE);
}

/** Every field a ledger has, of the kind the empty ledger's is; a file missing one is not a fold. */
function isWorkLedger(
  ledger: Record<string, unknown>,
): ledger is Record<string, unknown> & WorkLedger {
  return Object.entries(EMPTY_WORK_LEDGER).every(([field, empty]) => {
    const kept = ledger[field];
    if (empty instanceof Map) return kept instanceof Map;
    if (empty instanceof Set) return kept instanceof Set;
    return typeof empty === "number" && Number.isSafeInteger(kept);
  });
}

/**
 * The fold kept beside the store whose events are in `dataDirectory`, or `null` when there is none
 * this code made. The caller checks the event it ends at against the store before it folds on.
 */
export function readWorkLedgerFoldFile(dataDirectory: string): KeptWorkLedgerFold | null {
  const kept = readKeptFoldFile(foldPath(dataDirectory), WORK_LEDGER_FOLD_MODULES);
  if (kept === null) return null;
  const { fields: file, ledger } = kept;
  if (
    !Number.isSafeInteger(file.seq) ||
    (file.seq as number) < 1 ||
    typeof file.eventId !== "string" ||
    typeof file.eventHash !== "string" ||
    !isWorkLedger(ledger)
  )
    return null;
  return {
    ledger,
    seq: file.seq as number,
    eventId: file.eventId,
    eventHash: file.eventHash,
  };
}

/**
 * Keeps `fold` beside the store, or notes why it could not (see writeKeptFoldFile), and answers
 * which. A fold that is kept removes the note.
 */
export function writeWorkLedgerFoldFile(
  dataDirectory: string,
  fold: KeptWorkLedgerFold,
): KeptFoldWrite {
  const write = writeKeptFoldFile(
    foldPath(dataDirectory),
    WORK_LEDGER_FOLD_MODULES,
    { seq: fold.seq, eventId: fold.eventId, eventHash: fold.eventHash },
    fold.ledger,
  );
  noteKeptFoldWrite(join(dataDirectory, WORK_LEDGER_FOLD_NOTE), write, fold.seq);
  return write;
}

/**
 * Why the last fold of the store whose events are in `dataDirectory` was not kept: `null` when the
 * last was kept or none was tried, `unknown` when the note does not read.
 */
export function readWorkLedgerFoldNote(dataDirectory: string): KeptFoldNote | "unknown" | null {
  return readKeptFoldNote(join(dataDirectory, WORK_LEDGER_FOLD_NOTE));
}
