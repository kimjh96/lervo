// The proof set a run leaves (ADR-1211): every recorded pass that another tree may be compared with,
// and every test file that failed since. It holds repository paths and function names only.
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";

import { isObjectName } from "./ci-proof-git.mjs";
import { ProofTable } from "./ci-proof-record.mjs";
import { runtimeOf } from "./ci-proof-run-ledgers.mjs";
import { readProofs } from "./ci-proof-tries.mjs";

const PROOF_SET_CONTRACT = "lervo-ci-proof-set-v1";
/** The artifact that holds one set, and its file. */
export const PROOF_SET_ARTIFACT = "lervo-ci-proofs";
export const PROOF_SET_FILE = "proofs.json.gz";

const zip = promisify(gzip);
const unzip = promisify(gunzip);

/** What each proof names by path, beside its modules and listings. */
const PATH_LISTS = ["inputs", "read", "trees", "absent", "dependencies"];

/**
 * The set of one run of `head`: an origin for each shard, with what it passed on which tree.
 * `functions`: from `readProofRecords`. A pass without its functions is no proof, and a ledger that
 * was cut off or lost its path lists names too little for one.
 */
export function createProofSet({ ledgers, functions, head }) {
  const origins = [];
  const failed = new Map();
  for (const ledger of ledgers) {
    const run = Number(ledger.run.id);
    for (const { file, result } of ledger.files) if (result === "failed") failed.set(file, run);
    if (ledger.partial || ledger.reduced) continue;
    const { outputs, proofs } = readProofs(ledger, functions);
    const { revision, tree, parents } = ledger.run;
    origins.push({
      run,
      head,
      revision,
      tree,
      parents,
      runtime: runtimeOf(ledger),
      outputs,
      proofs: new Map(
        [...proofs].filter(([, { result, modules }]) => result === "passed" && modules !== null),
      ),
    });
  }
  return { origins: origins.filter(({ proofs }) => proofs.size > 0), failed };
}

export function packProofSet({ origins, failed }) {
  const paths = new ProofTable();
  const names = new ProofTable();
  const modules = new ProofTable();
  const ids = (list) => list.map((path) => paths.id(path));
  const packed = origins.map(({ outputs, proofs, ...origin }) => ({
    ...origin,
    outputs: [...outputs].map(([output, sources]) => [paths.id(output), ids(sources)]),
    proofs: [...proofs.values()].map((proof) => ({
      file: paths.id(proof.file),
      ...Object.fromEntries(PATH_LISTS.map((list) => [list, ids(proof[list])])),
      listings: proof.listings.map(([path, kind]) => [paths.id(path), kind]),
      uncacheableReasons: proof.uncacheableReasons,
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
      modules: modules.values,
      paths: paths.values,
      names: names.values,
    }),
  );
}

export async function unpackProofSet(bytes) {
  const { contract, origins, failed, modules, paths, names } = JSON.parse(
    String(await unzip(bytes)),
  );
  if (contract !== PROOF_SET_CONTRACT) throw new Error(`ci_proof_set_contract: ${contract}`);
  for (const { head, revision, tree, parents } of origins)
    if (![head, revision, tree, ...parents].every(isObjectName))
      throw new Error("ci_proof_set_invalid: an origin names no commit or tree");
  const texts = (ids) => ids.map((id) => paths[id]);
  return {
    origins: origins.map(({ outputs, proofs, ...origin }) => ({
      ...origin,
      outputs: new Map(outputs.map(([output, sources]) => [paths[output], texts(sources)])),
      proofs: new Map(
        proofs.map((proof) => [
          paths[proof.file],
          {
            file: paths[proof.file],
            ...Object.fromEntries(PATH_LISTS.map((list) => [list, texts(proof[list])])),
            listings: proof.listings.map(([path, kind]) => [paths[path], kind]),
            uncacheableReasons: proof.uncacheableReasons,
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
  };
}
