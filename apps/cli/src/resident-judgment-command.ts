import { openProjectStorage } from "@lervo/project-storage";
import { residentJudgmentsIn } from "@lervo/repository-knowledge-runtime";

import { writeCommandError } from "./command-error-output.js";
import { serveResidentJudgments } from "./resident-judgment-worker.js";
import type { CliIo } from "./types.js";

/** `lervo knowledge worker --judgments`, which a resident starts (ADR-1147). */
export async function runResidentJudgmentWorker(io: CliIo): Promise<number> {
  try {
    await serveResidentJudgments(async (kind, call, control) => {
      const storage = await openProjectStorage(call.repositoryRoot);
      try {
        return await residentJudgmentsIn(storage)(kind, call, control);
      } finally {
        await storage.close();
      }
    });
  } catch (error) {
    writeCommandError(io, error, {});
    return 1;
  }
  // The resident is gone, and nobody reads what a pass that did not give way would still write.
  process.exit(0);
}
