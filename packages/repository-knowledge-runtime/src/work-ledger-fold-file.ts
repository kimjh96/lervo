// Why a store's work ledger fold was last not kept, noted beside the store for the owner's
// attention (rule_6fe42568). The fold itself is kept as rows read by key (work-ledger-fold-rows.ts,
// ADR-0826); its note keeps the form every kept fold's note has (kept-fold-file.ts).
import { join } from "node:path";

import {
  noteKeptFoldWrite,
  readKeptFoldNote,
  type KeptFoldNote,
  type KeptFoldWrite,
} from "./kept-fold-file.js";

/** Outside the fold's directory, which may be what refused it. */
const WORK_LEDGER_FOLD_NOTE = "work-ledger-fold-unkept.json";

/** Notes why the fold of a read at `seq` was not kept, or removes the note once one is kept. */
export function noteWorkLedgerFold(dataDirectory: string, write: KeptFoldWrite, seq: number): void {
  noteKeptFoldWrite(join(dataDirectory, WORK_LEDGER_FOLD_NOTE), write, seq);
}

/**
 * Why the last fold of the store whose events are in `dataDirectory` was not kept: `null` when the
 * last was kept or none was tried, `unknown` when the note does not read.
 */
export function readWorkLedgerFoldNote(dataDirectory: string): KeptFoldNote | "unknown" | null {
  return readKeptFoldNote(join(dataDirectory, WORK_LEDGER_FOLD_NOTE));
}
