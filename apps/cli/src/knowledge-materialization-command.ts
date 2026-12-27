import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import { recoveredText, recoverMaterialization } from "./knowledge-materialization-recovery.js";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import type { CliIo } from "./types.js";
import { knowledgeUsage } from "./knowledge-usage.js";

/** `lervo knowledge materialize --recover`: settles an interrupted knowledge materialization. */
export async function runKnowledgeMaterializationRecovery(
  args: string[],
  io: CliIo,
): Promise<number> {
  try {
    const parsed = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: {
        root: { type: "string" },
        recover: { type: "boolean" },
        json: { type: "boolean" },
      },
    });
    if (!parsed.values.recover) throw new CommandUsageError("materialize requires --recover.");
    const root = resolve(io.cwd, parsed.values.root ?? ".");
    const recovered = await recoverMaterialization(root);
    io.stdout(
      parsed.values.json
        ? `${JSON.stringify(recovered, null, 2)}\n`
        : `Knowledge materialization transaction recovered: ${recoveredText(recovered)}\nplan: ${recovered.planId}\n`,
    );
    return 0;
  } catch (error) {
    writeCommandError(io, error, { usage: knowledgeUsage });
    return 1;
  }
}
