import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  PROOF_RECORD_DIRECTORY,
  PROOF_SPOOL_DIRECTORY,
  createProofRecord,
  packProofRecord,
  proofRecordName,
  readProofSpool,
} from "./ci-proof-record.mjs";
import { ciTestRepositoryPath, readCiTestRun } from "./ci-test-ledger-output.mjs";

/**
 * Vitest reporter that joins what `ci-proof-recorder.mjs` left into one record for the shard
 * (ADR-1183, step 3). It never throws and never changes the exit code: a shard whose record could
 * not be written says so, and its files count as unknown.
 */
export default class CiProofReporter {
  #directory;
  #vitest;

  constructor({ directory }) {
    this.#directory = directory;
  }

  onInit(vitest) {
    this.#vitest = vitest;
  }

  async onTestRunEnd(testModules) {
    try {
      const { config } = this.#vitest;
      const run = readCiTestRun(config.root, config.shard ?? { index: 1, count: 1 });
      const record = createProofRecord({
        run,
        files: testModules.map(({ moduleId }) => ciTestRepositoryPath(config.root, moduleId)),
        records: await readProofSpool(resolve(this.#directory, PROOF_SPOOL_DIRECTORY)),
      });
      const output = resolve(this.#directory, PROOF_RECORD_DIRECTORY);
      const bytes = await packProofRecord(record);
      await mkdir(output, { recursive: true });
      await writeFile(resolve(output, proofRecordName(run.shard)), bytes);
      process.stdout.write(
        `CI function record: ${record.files.length} files, ${record.unrecorded.length} without one, ` +
          `${bytes.length} bytes\n`,
      );
    } catch (error) {
      process.stdout.write(`ci_proof_record_not_written: ${error?.message ?? error}\n`);
    }
  }
}
