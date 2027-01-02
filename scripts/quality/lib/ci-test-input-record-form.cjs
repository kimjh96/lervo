"use strict";

/**
 * The names that a process's input record and its reader share (ADR-0565, ADR-1229). It requires
 * nothing, because the Vitest configuration that loads the reader is bundled into one file.
 */

/** The folder of the ledger directory in which the processes of a shard leave their records. */
exports.CI_TEST_SPOOL = "spool";

/** What the name of a record's journal adds to the name of the record. */
exports.CI_TEST_JOURNAL = ".journal";

/** How a record ends whose process was ended without a word and whose journal holds the rest. */
exports.CI_TEST_JOURNAL_END = "journal";

/** The lists of a record whose entries are single values, each kept once. */
exports.CI_TEST_RECORD_LISTS = [
  "inputs",
  // The inputs whose bytes the process read; of the others it only saw that they are there.
  "reads",
  "modules",
  "absent",
  "trees",
  "writes",
  "dependencies",
  "host",
  "threads",
  "external",
  "notes",
];

/**
 * The facts of a journal beside one for each new entry of those lists. A line holds the name and
 * its values.
 */
exports.CI_TEST_FACT = {
  /** A bound of the record was reached. */
  truncated: "truncated",
  /** A path that was absent before is there now. */
  present: "present",
  /** A listing of a directory: its path, its kind, and its digest. */
  listing: "listing",
  /** A child of this name is about to start, and then has started or could not. */
  childStarting: "child-starting",
  childStarted: "child-started",
  /** The entry of a child, once for identical ones without a record of their own. */
  child: "child",
};
