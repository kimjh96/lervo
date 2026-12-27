// A store's ledger fold, kept in a file beside the store so a new process folds on from it instead
// of from the store's first event (pli_6867c925). The Git-hook gate, every command, and every hook
// the context server does not serve start a process that reads the ledger once; folding a long
// store's whole history each time cost a quarter of the gate's time and pushed it past its watchdog
// under load. The file's form, and why a foreign or stale file is only ignored, is kept-fold-file's.
import { lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import {
  KNOWLEDGE_STORE_FOLD_MODULES,
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";

import {
  codeOf,
  keptFoldCode,
  noteKeptFoldWrite,
  readKeptFoldFile,
  readKeptFoldNote,
  refused,
  writeKeptFoldFile,
  type FoldCodeSource,
  type KeptFoldNote,
} from "./kept-fold-file.js";

/** The directory of the folds beside the store, private to this host's user. */
const LEDGER_FOLD_DIRECTORY = "ledger";
/**
 * Each code keeps its fold in a file of its own, named by its identity (ADR-0969), so code with
 * other rules never replaces the fold this code reads. The CLI, the Git-hook gate, and the terminal
 * hook runtime hold the same rules, so they share one (ADR-1017).
 */
const LEDGER_FOLD_FILE = /^fold-[0-9a-f]{64}\.json$/u;
/** The one file every code kept its fold in before ADR-0969; another code's file now. */
const SHARED_LEDGER_FOLD_FILE = "fold.json";
/**
 * Another code's fold that nothing has written for this long before this code's own keep is
 * removed (rule_018e7ae8): each install leaves one for each of its bundles. A code still in use
 * whose fold goes this way folds the store once more and keeps it again; a reader reads the whole
 * file at once, so it never loses one under its read.
 */
const UNUSED_FOLD_MS = 24 * 60 * 60 * 1000;
/** Why the last fold was not kept, outside the fold's directory, which may be what refused it. */
const LEDGER_FOLD_NOTE = "ledger-fold-unkept.json";

/**
 * The digest of the ledger's fold rules this bundle was built with, set by
 * `knowledge-ledger-fold-rules.mjs`; code that runs from its modules' own files has none.
 */
declare const __LERVO_KNOWLEDGE_LEDGER_FOLD_RULES__: string;

/** What this process's fold code is known by. */
function foldCode(): FoldCodeSource {
  return {
    modules: KNOWLEDGE_STORE_FOLD_MODULES,
    rules:
      typeof __LERVO_KNOWLEDGE_LEDGER_FOLD_RULES__ === "string"
        ? __LERVO_KNOWLEDGE_LEDGER_FOLD_RULES__
        : null,
  };
}

/** A fold of a store's ledger events up to the one at `seq`, whose hash is `eventHash`. */
interface KeptLedgerFold {
  ledger: KnowledgeStoreLedger;
  seq: number;
  eventHash: string | null;
}

/** This code's own fold file beside the store; `null` when the code has no identity to name it. */
function ledgerFoldPath(storeDirectory: string): string | null {
  const code = keptFoldCode(foldCode())?.code;
  const file = `fold-${code?.replace(/^sha256:/u, "")}.json`;
  return LEDGER_FOLD_FILE.test(file) ? join(storeDirectory, LEDGER_FOLD_DIRECTORY, file) : null;
}

/**
 * Removes the folds of other codes last written `UNUSED_FOLD_MS` or longer before this code's own
 * fold at `ownPath`, which was just kept, so both times are the file system's. A file another
 * process removes meanwhile is gone either way; any other failure throws.
 */
function removeUnusedFolds(storeDirectory: string, ownPath: string): void {
  const directory = join(storeDirectory, LEDGER_FOLD_DIRECTORY);
  const keptAt = lstatSync(ownPath).mtimeMs;
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (path === ownPath) continue;
    if (name !== SHARED_LEDGER_FOLD_FILE && !LEDGER_FOLD_FILE.test(name)) continue;
    const written = lstatSync(path, { throwIfNoEntry: false })?.mtimeMs;
    if (written !== undefined && keptAt - written >= UNUSED_FOLD_MS) rmSync(path, { force: true });
  }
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
 * The fold this code kept beside the store at `storeDirectory`, or `null` when there is none.
 * The caller checks it against the store before it folds on from it.
 */
export function readLedgerFoldFile(storeDirectory: string): KeptLedgerFold | null {
  const path = ledgerFoldPath(storeDirectory);
  const kept = path === null ? null : readKeptFoldFile(path, foldCode());
  return kept === null ? null : foldOf(kept.fields, kept.ledger);
}

/**
 * Keeps `fold` beside the store at `storeDirectory` as this code's own, and removes the folds other
 * codes no longer use; false when it could not keep it. Why a fold was not kept, or an unused one
 * not removed, is noted beside the store, so neither happens unseen.
 */
export function writeLedgerFoldFile(storeDirectory: string, fold: KeptLedgerFold): boolean {
  if (fold.seq < 1 || fold.eventHash === null) return false;
  const note = join(storeDirectory, LEDGER_FOLD_NOTE);
  const path = ledgerFoldPath(storeDirectory);
  const write =
    path === null
      ? refused("no_code_identity")
      : writeKeptFoldFile(
          path,
          foldCode(),
          { seq: fold.seq, eventHash: fold.eventHash },
          fold.ledger,
        );
  noteKeptFoldWrite(note, write, fold.seq);
  if (path === null || write !== "kept") return false;
  try {
    removeUnusedFolds(storeDirectory, path);
  } catch (error) {
    noteKeptFoldWrite(note, refused("unwritable", { code: codeOf(error) }), fold.seq);
  }
  return true;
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
