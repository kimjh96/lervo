import { parseArgs } from "node:util";
import { openProjectStorage } from "@lervo/project-storage";
import { probeKnowledgeProviderAvailability } from "@lervo/repository-knowledge-runtime";
import { CommandUsageError, withheldFailure, writeCommandError } from "./command-error-output.js";
import { hostRepositoryRoots } from "./knowledge-host-repositories.js";
import type { CliIo } from "./types.js";
import { KNOWLEDGE_BACKGROUND_TEXT } from "./knowledge-background-text.js";

const usage =
  "Usage: lervo knowledge convergence provider-probe --provider <codex|claude> [--json]";

export async function runKnowledgeProviderProbeCommand(
  args: readonly string[],
  io: CliIo,
): Promise<number> {
  try {
    const { values } = parseArgs({
      args: [...args],
      strict: true,
      allowPositionals: false,
      options: { provider: { type: "string" }, json: { type: "boolean" } },
    });
    if (values.provider !== "codex" && values.provider !== "claude")
      throw new CommandUsageError(KNOWLEDGE_BACKGROUND_TEXT.probeProviderUnnamed);
    const storage = await openProjectStorage(io.cwd);
    try {
      const result = await probeKnowledgeProviderAvailability({
        storage,
        provider: values.provider,
        // A resumed provider clears its recorded failures in every repository on this host.
        hostRepositoryRoots: await hostRepositoryRoots(),
      });
      io.stdout(`${JSON.stringify(result, null, values.json ? 2 : undefined)}\n`);
      return result.resumed ? 0 : 1;
    } finally {
      await storage.close();
    }
  } catch (error) {
    writeCommandError(
      io,
      withheldFailure(
        error,
        "knowledge_provider_probe_failed",
        KNOWLEDGE_BACKGROUND_TEXT.providerUnprobed,
      ),
      { json: args.includes("--json"), usage },
    );
    return 1;
  }
}
