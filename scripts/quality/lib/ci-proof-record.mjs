import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";

/**
 * The function record of one shard (ADR-1183, step 3): for each test file, the repository modules
 * its own process loaded and the functions it ran in each. It stands beside the shard's ledger,
 * which names everything else the file used. Records hold repository paths and function names only.
 */
export const PROOF_RECORD_CONTRACT = "lervo-ci-proof-record-v1";
/** The variable that is `on` for a run that records functions. */
export const PROOF_RECORDING_SWITCH = "LERVO_CI_TEST_FUNCTIONS";
/** Where the recorder leaves one file for each test file, below the ledger directory. */
export const PROOF_SPOOL_DIRECTORY = "functions-spool";
/** What the test job uploads, below the ledger directory. */
export const PROOF_RECORD_DIRECTORY = "functions";

export const proofRecordName = ({ index, count }) => `functions-shard-${index}-of-${count}.json.gz`;
const recordName = /^functions-shard-\d+-of-\d+\.json\.gz$/u;

const zip = promisify(gzip);
const unzip = promisify(gunzip);

/** Gives equal values one number, so that what thousands of files share is written once. */
export class ProofTable {
  values = [];
  #ids = new Map();

  id(key, value = key) {
    if (!this.#ids.has(key)) {
      this.#ids.set(key, this.values.length);
      this.values.push(value);
    }
    return this.#ids.get(key);
  }
}

/** Reads what the recorder left; a file cut off while it was written is left out. */
export async function readProofSpool(directory) {
  let names;
  try {
    names = await readdir(directory);
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  const records = [];
  for (const name of names.toSorted()) {
    const text = await readFile(resolve(directory, name), "utf8");
    try {
      records.push(JSON.parse(text));
    } catch {
      process.stdout.write(`ci_proof_record_unreadable: ${name} holds no whole record\n`);
    }
  }
  return records;
}

/** `files`: the shard's test files. `records`: `{ file, modules: [[path, [name]]] }` of each. */
export function createProofRecord({ run, files, records }) {
  const names = new ProofTable();
  const modules = new ProofTable();
  const byFile = new Map(records.map((record) => [record.file, record.modules]));
  return {
    schemaVersion: 1,
    contract: PROOF_RECORD_CONTRACT,
    run,
    files: files.flatMap((file) =>
      byFile.has(file)
        ? [
            [
              file,
              byFile.get(file).map(([path, ran]) => {
                const entry = [path, ran.toSorted().map((name) => names.id(name))];
                return modules.id(JSON.stringify(entry), entry);
              }),
            ],
          ]
        : [],
    ),
    modules: modules.values,
    names: names.values,
    unrecorded: files.filter((file) => !byFile.has(file)),
  };
}

export const packProofRecord = (record) => zip(JSON.stringify(record));

/** Every file's modules in the shard records below `directory`: `Map<file, Map<path, [name]>>`. */
export async function readProofRecords(directory) {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true });
  const files = new Map();
  for (const entry of entries.filter(({ name }) => recordName.test(name))) {
    const bytes = await readFile(resolve(entry.parentPath, entry.name));
    const record = JSON.parse(String(await unzip(bytes)));
    if (record.contract !== PROOF_RECORD_CONTRACT)
      throw new Error(`ci_proof_record_contract: ${entry.name} holds ${record.contract}`);
    for (const [file, modules] of record.files)
      files.set(
        file,
        new Map(
          modules.map((id) => {
            const [path, ran] = record.modules[id];
            return [path, ran.map((name) => record.names[name])];
          }),
        ),
      );
  }
  return files;
}
