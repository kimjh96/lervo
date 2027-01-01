#!/usr/bin/env node
// Writes the proof set of this run (ADR-1211) from the ledgers and the function records of its shards,
// and from the older proofs in the directory of its choice, which has none when no choice was made.
//
//   ci-proof-set.mjs <records> <choice> <output>
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { CARRIED_FILE } from "./lib/ci-proof-choice-report.mjs";
import { readProofRecords } from "./lib/ci-proof-record.mjs";
import {
  PROOF_SET_FILE,
  createProofSet,
  packProofSet,
  unpackProofSet,
} from "./lib/ci-proof-set.mjs";
import { readShardLedgers } from "./lib/ci-test-ledger-runs.mjs";

const [records, choice, output] = process.argv.slice(2).map((path) => resolve(path));
if (output === undefined)
  throw new Error(
    "ci_proof_set_usage: it needs three directories. Run ci-proof-set.mjs <records> <choice> <output>.",
  );

/** The older proofs that hold for this tree, or `null` when no choice was made. */
async function readCarried() {
  let bytes;
  try {
    bytes = await readFile(resolve(choice, CARRIED_FILE));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
  return unpackProofSet(bytes);
}

// GitHub makes no directory for a run without a record. Its set then only says so.
await mkdir(records, { recursive: true });
const set = createProofSet({
  ledgers: await readShardLedgers(records),
  functions: await readProofRecords(records),
  head: process.env.HEAD_SHA,
  run: Number(process.env.GITHUB_RUN_ID),
  carried: await readCarried(),
});
const proofs = set.origins.reduce((sum, origin) => sum + origin.proofs.size, 0);
process.stdout.write(
  `ci_proof_set: ${proofs} proofs of ${set.origins.length} shards, ${set.failed.size} failed files, passes count from run ${set.countsFrom}\n`,
);
// Also without a proof: what failed here ends the older ones.
await mkdir(output, { recursive: true });
await writeFile(resolve(output, PROOF_SET_FILE), await packProofSet(set));
