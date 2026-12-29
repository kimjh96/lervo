import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { createTerminalCoverageReport } from "@lervo/diagnostics";
import {
  openProjectStorage,
  openReadOnlyKnowledgeStoreStorage,
  type KnowledgeStoreStorage,
  type ProjectStorage,
} from "@lervo/project-storage";
import { scanTurnRuleUse } from "@lervo/repository-knowledge-runtime";

import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import { terminalUsage } from "./terminal-command-usage.js";
import { formatTerminalCoverageReport } from "./terminal-coverage-format.js";
import { knowledgeObservable } from "./terminal-knowledge-reading.js";
import { resolveTerminalRepositoryRoot } from "./terminal-repository-root.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

/** `lervo terminal coverage`: which recorded turns Lervo's hooks covered. */
export async function runTerminalCoverageCommand(args: string[], io: CliIo): Promise<number> {
  let storage: ProjectStorage | undefined;
  let knowledge: KnowledgeStoreStorage | null = null;
  try {
    const parsed = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: {
        root: { type: "string" },
        provider: { type: "string" },
        limit: { type: "string" },
        json: { type: "boolean" },
      },
    });
    if (
      parsed.values.provider !== undefined &&
      parsed.values.provider !== "codex" &&
      parsed.values.provider !== "claude"
    )
      throw new CommandUsageError("--provider must be codex or claude.");
    const limit = parsed.values.limit === undefined ? 20 : Number(parsed.values.limit);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw new CommandUsageError("--limit must be an integer between 1 and 100.");
    // A linked worktree's turns are recorded in its registered repository (ADR-0633).
    const root = (
      await resolveCommandRoots(
        await resolveTerminalRepositoryRoot(resolve(io.cwd, parsed.values.root ?? ".")),
      )
    ).evidenceRoot;
    storage = await openProjectStorage(root);
    // A store that does not open still leaves the rest of the report; its turns say so by code.
    const rules = await openReadOnlyKnowledgeStoreStorage(root).catch((error: unknown) => {
      const { code, message } = error as NodeJS.ErrnoException;
      io.stderr(`knowledge_store_unreadable: ${code ?? "unknown"}: ${message}\n`);
      return null;
    });
    knowledge = rules;
    const report = createTerminalCoverageReport({
      projectId: storage.manifest.projectId,
      events: storage.events,
      ...(parsed.values.provider === undefined ? {} : { provider: parsed.values.provider }),
      limit,
      ruleUse: (windows) =>
        rules === null ? null : scanTurnRuleUse(rules, windows, knowledgeObservable),
    });
    if (parsed.values.json) {
      io.stdout(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      io.stdout(formatTerminalCoverageReport(report));
    }
    return 0;
  } catch (error) {
    writeCommandError(io, error, { usage: terminalUsage });
    return 1;
  } finally {
    await knowledge?.close().catch(() => undefined);
    await storage?.close();
  }
}
