#!/usr/bin/env node
// Writes the proof set of this run (ADR-1211) from the ledgers and the function records of its shards.
//
//   ci-proof-set.mjs <records> <output>
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { readProofRecords } from "./lib/ci-proof-record.mjs";
import { PROOF_SET_FILE, createProofSet, packProofSet } from "./lib/ci-proof-set.mjs";
import { readCiTestLedgers } from "./lib/ci-test-ledger-runs.mjs";

const [records, output] = process.argv.slice(2).map((path) => resolve(path));
if (output === undefined)
  throw new Error(
    "ci_proof_set_usage: it needs two directories. Run ci-proof-set.mjs <records> <output>.",
  );

const set = createProofSet({
  ledgers: await readCiTestLedgers(records),
  functions: await readProofRecords(records),
  head: process.env.HEAD_SHA,
});
const proofs = set.origins.reduce((sum, origin) => sum + origin.proofs.size, 0);
process.stdout.write(`ci_proof_set: ${proofs} proofs, ${set.failed.size} failed files\n`);
if (proofs > 0) {
  await mkdir(output, { recursive: true });
  await writeFile(resolve(output, PROOF_SET_FILE), await packProofSet(set));
  await appendFile(process.env.GITHUB_OUTPUT, "kept=true\n");
}
