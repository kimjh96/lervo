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

/**
 * What a fold's code is known by. `modules` are the files of the modules that fold. `rules`, when
 * the build named them, is a digest of what those modules hold, so bundles with the same rules
 * share a fold; without it the code is known by its files (ADR-1017).
 */
export interface FoldCodeSource {
  readonly modules: readonly string[];
  readonly rules: string | null;
}

const identities = new Map<string, string | null>();

/** The fold modules' path, size, inode, and modification time now; `null` when one is not a file. */
function statIdentity(modules: readonly string[]): string | null {
  try {
    const hash = createHash("sha256");
    for (const url of new Set(modules)) {
      const path = fileURLToPath(url);
      const stat = statSync(path);
      hash.update(`${path}\0${stat.size}\0${stat.ino}\0${stat.mtimeMs}\0`);
    }
    return `sha256:${hash.digest("hex")}`;
  } catch {
    return null;
  }
}

/**
 * The files of `modules` as this process first found them, by their stat, not their bytes: the
 * installed bundle that holds them is megabytes, and a new file at any of them has a new inode.
 * `null` when a module is not a file.
 */
function firstStatIdentity(modules: readonly string[]): string | null {
  const key = modules.join("\0");
  const known = identities.get(key);
  if (known !== undefined) return known;
  const identity = statIdentity(modules);
  identities.set(key, identity);
  return identity;
}

/**
 * The code that folds. A fold is reused only by code that folds the same way: code with the same
 * `rules` when the build named them, else the very files that made it. The rules' identity takes in
 * the file's form, so releases that keep a fold in another form keep it under another name. `null`
 * when a module is not a file, and no fold is kept.
 */
function foldCodeIdentity({ modules, rules }: FoldCodeSource): string | null {
  const files = firstStatIdentity(modules);
  if (files === null || rules === null) return files;
  return `sha256:${createHash("sha256").update(`${SCHEMA_VERSION}\0${rules}`).digest("hex")}`;
}

/** An install has replaced the files this process first found its fold modules in. */
function isSuperseded(modules: readonly string[]): boolean {
  return statIdentity(modules) !== firstStatIdentity(modules);
}

/** The code that folds, and whether an install has since replaced it. */
export interface KeptFoldCode {
  readonly code: string;
  readonly superseded: boolean;
}

/**
 * The code that folds, as this process first found it, and whether it is still what is installed:
 * a superseded process keeps no fold the installed code would only ignore (pli_d5b8519c). `null`
 * when a fold module is not a file, and no fold is kept.
 */
export function keptFoldCode(source: FoldCodeSource): KeptFoldCode | null {
  const code = foldCodeIdentity(source);
  if (code === null) return null;
  return { code, superseded: isSuperseded(source.modules) };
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
export function refuseFlattened(_key: string, value: unknown): unknown {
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
 * file there holds a fold the code of `source` made. The caller checks what they hold, and the fold
 * against its store, before it folds on from it.
 */
export function readKeptFoldFile(
  path: string,
  source: FoldCodeSource,
): { readonly fields: Record<string, unknown>; readonly ledger: Record<string, unknown> } | null {
  const code = foldCodeIdentity(source);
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
 * Why a fold was not kept. `over_bound`: it is `bytes` long, past the bound a reader reads.
 * `unencodable`: it holds a value the file cannot keep. `no_code_identity`: a fold module is not a
 * file. `unwritable`: the file system or database refused it with `code`. `busy`: another process
 * held the fold's database past the wait for it.
 */
export interface KeptFoldRefusal {
  readonly reason: "over_bound" | "unencodable" | "no_code_identity" | "unwritable" | "busy";
  readonly bytes: number | null;
  readonly code: string | null;
}

/**
 * What a write of a fold came to: `kept`, a refusal, or `superseded`: this process's fold modules
 * are no longer the ones installed, so a process started before an install keeps no fold that the
 * installed code would only ignore, and never replaces the one it keeps (pli_d5b8519c). A
 * superseded write is no refusal: the installed code keeps its own fold, so it notes nothing.
 */
export type KeptFoldWrite = "kept" | "superseded" | KeptFoldRefusal;

export function refused(
  reason: KeptFoldRefusal["reason"],
  detail: { bytes?: number; code?: string } = {},
): KeptFoldRefusal {
  return { reason, bytes: detail.bytes ?? null, code: detail.code ?? null };
}

/** The file system's code for `error`, or `write_failed` when it names none. */
export function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Za-z0-9_]{1,64}$/u.test(code) ? code : "write_failed";
}

/** The fold as the file keeps it, or why it cannot be kept. */
function contentOf(
  fields: Record<string, unknown>,
  code: string,
  ledger: object,
): string | KeptFoldRefusal {
  let content: string;
  try {
    content = JSON.stringify(
      { ...fields, schemaVersion: SCHEMA_VERSION, code, ledger: encodeLedger(ledger) },
      refuseFlattened,
    );
  } catch {
    return refused("unencodable");
  }
  const bytes = Buffer.byteLength(content);
  return bytes > MAXIMUM_BYTES ? refused("over_bound", { bytes }) : content;
}

/**
 * Keeps `fields` and `ledger` at `path`, owner-only and atomically: a temporary file renamed over the last one,
 * so a reader sees one whole fold or the last. Two writers race only to leave one of two folds the
 * store held, and a reader checks either against the store. A fold that cannot be kept is left to
 * the next reader to fold again, so a failure here changes no read: it never throws, and answers
 * why it kept nothing for its caller to note (see noteKeptFoldWrite).
 */
export function writeKeptFoldFile(
  path: string,
  source: FoldCodeSource,
  fields: Record<string, unknown>,
  ledger: object,
): KeptFoldWrite {
  const code = foldCodeIdentity(source);
  if (code === null) return refused("no_code_identity");
  if (isSuperseded(source.modules)) return "superseded";
  const content = contentOf(fields, code, ledger);
  if (typeof content !== "string") return content;
  const directory = dirname(path);
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const stat = lstatSync(directory);
    // A symbolic link is not taken for the directory either.
    if (!stat.isDirectory()) return refused("unwritable", { code: "ENOTDIR" });
    writeFileSync(temporary, content, { mode: 0o600, flag: "wx" });
    renameSync(temporary, path);
    return "kept";
  } catch (error) {
    // A write that made its temporary file and then failed partway (ENOSPC, EDQUOT) leaves that
    // file, so it is always removed; its refusal is the answer, not a throw (pli_690d21d3).
    removeTemporary(temporary);
    return refused("unwritable", { code: codeOf(error) });
  }
}

/**
 * Removes the temporary file of a failed write, if there is one. A directory that refused the write
 * may refuse the removal too (ENOTDIR, EACCES); the write's own refusal is still what its caller is
 * told, and a removal that fails where the file was made leaves one hidden temporary file.
 */
function removeTemporary(temporary: string): void {
  try {
    rmSync(temporary, { force: true });
  } catch {
    // Intentionally narrow: the refusal of the write above is the failure reported.
  }
}

/** The note of a fold that was not kept: why, and the event its read had folded to. */
export interface KeptFoldNote extends KeptFoldRefusal {
  readonly seq: number;
}

const NOTE_SCHEMA_VERSION = 1;
/** Bounds a note's read; a note is a few fields. */
const MAXIMUM_NOTE_BYTES = 4096;

/**
 * Notes at `notePath` why the fold of a read that had folded to `seq` was not kept, or removes the
 * note once one is kept, so a fold no process can keep is seen, not folded again from the start by
 * every process without a trace (rule_6fe42568). The note lives outside the fold's directory, which
 * may be the thing that refused. A note that cannot be written either leaves the store, whose own
 * files sit beside it, to fail its next write where it is seen.
 */
export function noteKeptFoldWrite(notePath: string, write: KeptFoldWrite, seq: number): void {
  try {
    if (write === "superseded") return;
    if (write === "kept") {
      rmSync(notePath, { force: true });
      return;
    }
    const temporary = join(dirname(notePath), `.${randomUUID()}.tmp`);
    writeFileSync(
      temporary,
      JSON.stringify({ schemaVersion: NOTE_SCHEMA_VERSION, ...write, seq }),
      { mode: 0o600, flag: "wx" },
    );
    try {
      renameSync(temporary, notePath);
    } catch {
      removeTemporary(temporary);
    }
  } catch {
    // Intentionally narrow: the store's own writes beside the note fail where they are seen.
  }
}

/** The note at `notePath`, or `null` when there is none; a note that does not parse is `unknown`. */
export function readKeptFoldNote(notePath: string): KeptFoldNote | "unknown" | null {
  let descriptor: number;
  try {
    descriptor = openSync(notePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    return codeOf(error) === "ENOENT" ? null : "unknown";
  }
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.size > MAXIMUM_NOTE_BYTES) return "unknown";
    const note = JSON.parse(readFileSync(descriptor, "utf8")) as Record<string, unknown> | null;
    const reasons: readonly unknown[] = [
      "over_bound",
      "unencodable",
      "no_code_identity",
      "unwritable",
      "busy",
    ];
    if (
      note?.schemaVersion !== NOTE_SCHEMA_VERSION ||
      !reasons.includes(note.reason) ||
      !Number.isSafeInteger(note.seq) ||
      !(note.bytes === null || Number.isSafeInteger(note.bytes)) ||
      !(note.code === null || typeof note.code === "string")
    )
      return "unknown";
    return {
      reason: note.reason as KeptFoldRefusal["reason"],
      bytes: note.bytes as number | null,
      code: note.code as string | null,
      seq: note.seq as number,
    };
  } catch {
    return "unknown";
  } finally {
    closeSync(descriptor);
  }
}
