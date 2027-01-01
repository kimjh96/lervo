import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  renameSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";

import { lstatOrNull } from "./change-channel-layout.js";
import { removeRecord } from "./change-channel-state.js";

/** A record is filled with spaces to a multiple of this, so one of another length fits its place. */
const RECORD_BLOCK_BYTES = 1_024;
const RECORD_MODE = 0o600;
const RECORD_FOLDER_MODE = 0o700;

/**
 * One record its owner writes for as long as it lives. The file stays open and its bytes are
 * replaced by one write of the same length: the host's file event service reports a file when a
 * writer closes it, so a record written every few seconds reports nothing. One write of at most a
 * few blocks is whole to a reader and to a kill. The file is replaced, whole and under another name
 * first, when it is not there yet, was removed, or no longer has room.
 */
export function heldRecord(path: string): { write(value: unknown): void; close(): void } {
  let descriptor: number | null = null;
  let length = 0;
  const release = () => {
    if (descriptor !== null) closeSync(descriptor);
    descriptor = null;
  };
  const standsAtPath = (held: number): boolean => {
    const found = lstatOrNull(path);
    return found !== null && found.isFile() && found.ino === fstatSync(held).ino;
  };
  const replace = (bytes: Buffer): void => {
    release();
    mkdirSync(dirname(path), { recursive: true, mode: RECORD_FOLDER_MODE });
    const temporary = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    const created = openSync(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
      RECORD_MODE,
    );
    try {
      writeWhole(created, bytes);
      renameSync(temporary, path);
    } catch (error) {
      closeSync(created);
      removeRecord(temporary);
      throw error;
    }
    descriptor = created;
    length = bytes.byteLength;
  };
  return {
    /** Never throws: the service's own health still reports a directory it cannot write. */
    write: (value) => {
      try {
        const bytes = padded(`${JSON.stringify(value)}\n`);
        if (descriptor !== null && bytes.byteLength === length && standsAtPath(descriptor))
          writeWhole(descriptor, bytes);
        else replace(bytes);
      } catch {
        // The records directory is unwritable.
      }
    },
    close: release,
  };
}

function padded(text: string): Buffer {
  const bytes = Buffer.from(text, "utf8");
  const size = Math.ceil(bytes.byteLength / RECORD_BLOCK_BYTES) * RECORD_BLOCK_BYTES;
  return Buffer.concat([bytes, Buffer.alloc(size - bytes.byteLength, " ")]);
}

function writeWhole(descriptor: number, bytes: Buffer): void {
  const written = writeSync(descriptor, bytes, 0, bytes.byteLength, 0);
  if (written !== bytes.byteLength) throw new Error("A channel record was written in part.");
}
