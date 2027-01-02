"use strict";

const { mkdirSync, renameSync, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");

const { hrtime, stringify } = require("./ci-test-input-intrinsics.cjs");
const { CI_TEST_JOURNAL, CI_TEST_SPOOL } = require("./ci-test-input-record-form.cjs");

/**
 * Where one process leaves its record for the ledger (ADR-0565). `describe()` answers the whole
 * record as it is now. It is written again at most once a second while observations arrive, and at
 * the end of the process.
 *
 * A process that a test started, or a thread, can be ended without a word. It keeps a journal too:
 * each new fact is written down before the observed call goes on, so what it left is whole whenever
 * it ends (ADR-1229). When the journal cannot be written, the record says so.
 */
const writeIntervalNanoseconds = 1_000_000_000n;

function createSpool({ directory, name, now, describe }) {
  const folder = resolve(directory, CI_TEST_SPOOL);
  const file = resolve(folder, name);
  let writing = false;
  let writtenAt = hrtime();
  let end = null;
  let journaled = false;

  function write(marker) {
    if (writing) return;
    writing = true;
    try {
      if (marker !== null && end !== "exit") end = marker;
      const record = { ...describe(), end, journaled, spooledAt: now() };
      mkdirSync(folder, { recursive: true });
      const temporary = `${file}.partial`;
      writeFileSync(temporary, stringify(record));
      renameSync(temporary, file);
    } catch {
      // A lost record is reported by the ledger as an unobserved process.
    } finally {
      writtenAt = hrtime();
      writing = false;
    }
  }

  return {
    /**
     * `marker` is `exit` once the process exits, `file` after a worker's last file hook, or `setup`
     * after Vitest's global setup.
     */
    write,
    writeWhenDue() {
      if (!writing && hrtime() - writtenAt >= writeIntervalNanoseconds) write(null);
    },
    keepJournal() {
      journaled = true;
      write(null);
    },
    /** Whether a fact is written down now, so the caller settles what it observed at once. */
    writesFacts: () => journaled && !writing,
    fact(fact) {
      if (!journaled) return;
      try {
        writeFileSync(`${file}${CI_TEST_JOURNAL}`, `${stringify(fact)}\n`, { flag: "a" });
      } catch {
        journaled = false;
        write(null);
      }
    },
  };
}

module.exports = { createSpool };
