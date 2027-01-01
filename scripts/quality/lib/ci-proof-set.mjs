// The proof set a run leaves (ADR-1211): every recorded pass that another tree may be compared with,
// its own and the older ones that hold for its tree, and every test file that failed since. It holds
// repository paths and function names only.
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";

import { isObjectName } from "./ci-proof-git.mjs";
import { PATH_LISTS, readProofs } from "./ci-proof-ledger.mjs";
import { ProofTable } from "./ci-proof-record.mjs";
import { runtimeOf } from "./ci-proof-run-ledgers.mjs";
import { namesEveryResult } from "./ci-test-ledger-runs.mjs";

const PROOF_SET_CONTRACT = "lervo-ci-proof-set-v1";
/** The artifact that holds one set, and its file. */
export const PROOF_SET_ARTIFACT = "lervo-ci-proofs";
export const PROOF_SET_FILE = "proofs.json.gz";

/** How many origins a set may hold: a plan compares its tree with that of each. */
export const MAXIMUM_ORIGINS = 64;

const zip = promisify(gzip);
const unzip = promisify(gunzip);

/**
 * What ends passes in any of `sets`: the newest failure of each file, and the run from which passes
 * count at all.
 */
export function endsOf(sets) {
  const failed = new Map();
  for (const { failed: failures } of sets)
    for (const [file, run] of failures) failed.set(file, Math.max(run, failed.get(file) ?? 0));
  return { failed, countsFrom: Math.max(0, ...sets.map(({ countsFrom }) => countsFrom)) };
}

/** The proofs of `origin` for the files that `own`, a later run's set, neither passed nor failed. */
function untouchedBy(own, origin) {
  const ran = (file) => own.failed.has(file) || own.origins.some(({ proofs }) => proofs.has(file));
  return { ...origin, proofs: new Map([...origin.proofs].filter(([file]) => !ran(file))) };
}

/**
 * The set of the run `run` of `head`: an origin for each shard, with what it passed on which tree, and
 * `carried`, the older proofs that hold for its tree with the failures they were compared with. Each
 * keeps the tree that passed it (ADR-1211, decision 1). `functions`: from `readProofRecords`.
 *
 * Without `carried`, which is `null` when no choice was made, or without a whole ledger of every shard
 * the run cannot name each failure. Then no pass from before it counts.
 */
export function createProofSet({ ledgers, functions, head, run, carried }) {
  const own = ownSet({ ledgers, functions, head });
  const tells = carried !== null && namesEveryResult(ledgers);
  const older = carried ?? { origins: [], failed: new Map(), countsFrom: 0 };
  return {
    origins: [...own.origins, ...older.origins.map((origin) => untouchedBy(own, origin))]
      .filter(({ proofs }) => proofs.size > 0)
      .toSorted((left, right) => right.proofs.size - left.proofs.size)
      .slice(0, MAXIMUM_ORIGINS),
    failed: endsOf([own, older]).failed,
    countsFrom: tells ? older.countsFrom : run,
  };
}

/**
 * What the shards of one run say themselves. A pass without its functions is no proof, and a ledger
 * that was cut off or lost its path lists names too little for one. In a shard that failed for something
 * without a file, any of the passes may be the cause.
 */
function ownSet({ ledgers, functions, head }) {
  const origins = [];
  const failed = new Map();
  for (const ledger of ledgers) {
    const run = Number(ledger.run.id);
    for (const { file, result } of ledger.files) if (result === "failed") failed.set(file, run);
    if (ledger.partial || ledger.reduced || ledger.unnamedFailure) continue;
    const { outputs, setup, proofs } = readProofs(ledger, functions);
    const { revision, tree, parents } = ledger.run;
    origins.push({
      run,
      head,
      revision,
      tree,
      parents,
      runtime: runtimeOf(ledger),
      outputs,
      setup,
      proofs: new Map(
        [...proofs].filter(([, { result, modules }]) => result === "passed" && modules !== null),
      ),
    });
  }
  return { origins, failed, countsFrom: 0 };
}

export function packProofSet({ origins, failed, countsFrom }) {
  const paths = new ProofTable();
  const names = new ProofTable();
  const modules = new ProofTable();
  const ids = (list) => list.map((path) => paths.id(path));
  const packedUse = (use) => ({
    ...Object.fromEntries(PATH_LISTS.map((list) => [list, ids(use[list])])),
    listings: use.listings.map(([path, kind]) => [paths.id(path), kind]),
    uncacheableReasons: use.uncacheableReasons,
  });
  const packed = origins.map(({ outputs, setup, proofs, ...origin }) => ({
    ...origin,
    setup: setup && packedUse(setup),
    outputs: [...outputs].map(([output, sources]) => [paths.id(output), ids(sources)]),
    proofs: [...proofs.values()].map((proof) => ({
      file: paths.id(proof.file),
      ...packedUse(proof),
      modules: [...proof.modules].map(([path, ran]) => {
        const entry = [paths.id(path), ran.map((name) => names.id(name))];
        return modules.id(JSON.stringify(entry), entry);
      }),
    })),
  }));
  return zip(
    JSON.stringify({
      contract: PROOF_SET_CONTRACT,
      origins: packed,
      failed: [...failed].map(([file, run]) => [paths.id(file), run]),
      countsFrom,
      modules: modules.values,
      paths: paths.values,
      names: names.values,
    }),
  );
}

export async function unpackProofSet(bytes) {
  const { contract, origins, failed, countsFrom, modules, paths, names } = JSON.parse(
    String(await unzip(bytes)),
  );
  if (contract !== PROOF_SET_CONTRACT) throw new Error(`ci_proof_set_contract: ${contract}`);
  for (const { head, revision, tree, parents } of origins)
    if (![head, revision, tree, ...parents].every(isObjectName))
      throw new Error("ci_proof_set_invalid: an origin names no commit or tree");
  const texts = (ids) => ids.map((id) => paths[id]);
  const useOf = (packed) => ({
    ...Object.fromEntries(PATH_LISTS.map((list) => [list, texts(packed[list])])),
    listings: packed.listings.map(([path, kind]) => [paths[path], kind]),
    uncacheableReasons: packed.uncacheableReasons,
  });
  return {
    // A set from before the setup was recorded has none, and then none of its proofs holds.
    origins: origins.map(({ outputs, setup = null, proofs, ...origin }) => ({
      ...origin,
      setup: setup && useOf(setup),
      outputs: new Map(outputs.map(([output, sources]) => [paths[output], texts(sources)])),
      proofs: new Map(
        proofs.map((proof) => [
          paths[proof.file],
          {
            file: paths[proof.file],
            ...useOf(proof),
            modules: new Map(
              proof.modules.map((id) => {
                const [path, ran] = modules[id];
                return [paths[path], ran.map((name) => names[name])];
              }),
            ),
          },
        ]),
      ),
    })),
    failed: new Map(failed.map(([file, run]) => [paths[file], run])),
    // The sets of the first runs that left one lack it: whole runs of `main` that carried nothing.
    countsFrom: countsFrom ?? 0,
  };
}
