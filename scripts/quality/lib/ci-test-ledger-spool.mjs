// Reads what the processes of a shard left in the recorder's spool: one record for each, and the
// journal of a process that ended without a word (ADR-0565, ADR-1229).

import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";

import recordForm from "./ci-test-input-record-form.cjs";

const { CI_TEST_FACT, CI_TEST_JOURNAL, CI_TEST_JOURNAL_END, CI_TEST_RECORD_LISTS, CI_TEST_SPOOL } =
  recordForm;

const isMissing = (error) => error?.code === "ENOENT";

/** A child whose starter was ended while it still waited, so nothing else is known of it. */
const unfinishedChild = (command) => ({
  command,
  args: [],
  cwd: "<unknown>",
  pid: null,
  inherited: false,
  idle: false,
  failed: false,
  count: 1,
});

/**
 * The record with the facts that its process wrote down one by one. A last line that was cut off
 * names nothing that happened: the observed call waits for its line.
 */
function withJournal(record, text) {
  const facts = text
    .split("\n")
    .slice(0, -1)
    .map((line) => JSON.parse(line));
  const lists = Object.fromEntries(
    CI_TEST_RECORD_LISTS.map((name) => [name, new Set(record[name])]),
  );
  const listings = { ...record.listings };
  const children = [];
  let starting = null;
  let { truncated } = record;
  for (const [name, value, kind, digest] of facts)
    if (name === CI_TEST_FACT.truncated) truncated = true;
    else if (name === CI_TEST_FACT.present) lists.absent.delete(value);
    else if (name === CI_TEST_FACT.listing)
      listings[value] = { ...listings[value], [kind]: digest };
    else if (name === CI_TEST_FACT.childStarting) starting = value;
    else if (name === CI_TEST_FACT.childStarted) starting = null;
    else if (name === CI_TEST_FACT.child) children.push(value);
    else lists[name].add(value);
  return {
    ...record,
    end: CI_TEST_JOURNAL_END,
    // When it read last is not known.
    spooledAt: undefined,
    ...Object.fromEntries(CI_TEST_RECORD_LISTS.map((name) => [name, [...lists[name]].sort()])),
    listings,
    // The journal names every child since the start, once; the record also counts repetitions.
    children: [
      ...record.children,
      ...children.slice(record.children.length),
      ...(starting === null ? [] : [unfinishedChild(starting)]),
    ],
    counts: {
      ...record.counts,
      host: Math.max(record.counts.host, lists.host.size),
      external: Math.max(record.counts.external, lists.external.size),
    },
    truncated,
    writesDropped: record.writesDropped || truncated,
  };
}

/** A process that did nothing new after its first record has no journal. */
async function readJournal(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return "";
    throw error;
  }
}

async function readRecord(path) {
  const record = JSON.parse(await readFile(path, "utf8"));
  return record.end === null && record.journaled
    ? withJournal(record, await readJournal(`${path}${CI_TEST_JOURNAL}`))
    : record;
}

/**
 * The records of a shard's ledger directory. One that was cut off while it was written is left out,
 * and the ledger then names its process as one that nobody saw.
 */
export async function readCiTestSpool(ledgerDirectory) {
  const directory = resolve(ledgerDirectory, CI_TEST_SPOOL);
  const records = [];
  let names = [];
  try {
    names = await readdir(directory);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  for (const name of names.filter((entry) => entry.endsWith(".json")).sort()) {
    try {
      records.push(await readRecord(resolve(directory, name)));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return records;
}
