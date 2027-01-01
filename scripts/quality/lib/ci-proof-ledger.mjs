// What a proof holds (ADR-1183, step 3), read from the ledger of a shard and its function record. The
// job that keeps the proofs of a run reads them without the installed packages.
import { readCiTestLedgerFiles } from "./ci-test-ledger-read.mjs";

/** What a proof, or the global setup of its run, names by path beside its modules and listings. */
export const PATH_LISTS = ["inputs", "read", "trees", "absent", "dependencies"];

/** `{ outputs, setup, proofs }` of a ledger and its function record, as `createProofComparison` takes them. */
export function readProofs(ledger, functions) {
  const path = (id) => ledger.paths[id];
  const files = readCiTestLedgerFiles(ledger);
  const setup = ledger.setup ?? null;
  return {
    setup: setup && {
      ...Object.fromEntries(PATH_LISTS.map((list) => [list, setup[list].map(path)])),
      listings: setup.listings.map(([id, kind]) => [path(id), kind]),
      uncacheableReasons: setup.uncacheableReasons,
    },
    outputs: new Map(
      ledger.buildOutputs.map(({ output, sources }) => [path(output), sources.map(path)]),
    ),
    proofs: new Map(
      files.map((file, index) => [
        file.file,
        {
          ...file,
          failures: ledger.files[index].failures ?? [],
          read: (ledger.files[index].read ?? []).map(path),
          modules: functions.get(file.file) ?? null,
        },
      ]),
    ),
  };
}
