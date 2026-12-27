// `lervo knowledge store`: the knowledge store migration of this checkout's repository (ADR-0687,
// migration.md) and moving a store between hosts. Parsing and output only; the runtime decides.
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  applyKnowledgeStoreMigration,
  checkKnowledgeStoreMigrationBackup,
  exportKnowledgeStore,
  ghKnowledgeStoreMigrationForge,
  importKnowledgeStore,
  knowledgeStoreBackupWhole,
  knowledgeStoreMigrationStatus,
  planKnowledgeStoreMigration,
  restoreKnowledgeStoreMigration,
  verifyKnowledgeStoreMigration,
  type KnowledgeStoreMigrationContext,
} from "@lervo/repository-knowledge-runtime";

import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import {
  formatKnowledgeStoreApply,
  formatKnowledgeStoreBackupCheck,
  formatKnowledgeStoreImport,
  formatKnowledgeStoreMigrationPlan,
  formatKnowledgeStoreRestore,
  formatKnowledgeStoreVerification,
} from "./knowledge-store-migration-format.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

export const knowledgeStoreMigrationUsage = [
  "  lervo knowledge store status [--plan <plan-id> --backup] [--root <path>] [--json]",
  "  lervo knowledge store plan [--base <branch>] [--remote <name>] [--root <path>] [--json]",
  "  lervo knowledge store apply [--plan <plan-id>] [--base <branch>] [--remote <name>] [--root <path>] [--json]",
  "  lervo knowledge store verify --plan <plan-id> [--check <check-id>=passed|failed ...] [--root <path>] [--json]",
  "  lervo knowledge store restore --plan <plan-id> [--root <path>] [--json]",
  "  lervo knowledge store export [--output <path>] [--root <path>] [--json]",
  "  lervo knowledge store import --from <bundle> [--root <path>] [--json]",
].join("\n");

/** A `knowledge store` line its action does not take. */
const wrongLine = (message: string) =>
  new CommandUsageError(message, { code: "knowledge_store_arguments_invalid" });

const ACTIONS = ["status", "plan", "apply", "verify", "restore", "export", "import"];

const CHECK = /^([a-z][a-z0-9_]{0,63})=(passed|failed)$/u;

function measuredChecks(values: readonly string[]) {
  return values.map((value) => {
    const match = CHECK.exec(value);
    if (match === null) throw wrongLine(`--check takes <check-id>=passed|failed, not ${value}.`);
    return { checkId: match[1]!, result: match[2] as "passed" | "failed" };
  });
}

function output(io: CliIo, json: boolean, value: unknown, text: string): void {
  io.stdout(
    json ? `${JSON.stringify({ schemaVersion: 1, ...(value as object) }, null, 2)}\n` : text,
  );
}

/** Runs `lervo knowledge store <action>` against this checkout's project store. */
export async function runKnowledgeStoreMigration(args: string[], io: CliIo): Promise<number> {
  const json = args.includes("--json");
  try {
    const { values, positionals } = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        root: { type: "string" },
        json: { type: "boolean" },
        plan: { type: "string" },
        base: { type: "string" },
        remote: { type: "string" },
        check: { type: "string", multiple: true },
        output: { type: "string" },
        from: { type: "string" },
        backup: { type: "boolean" },
      },
    });
    const [action] = positionals;
    // Checked before the store opens (ADR-1032).
    if (action === undefined || positionals.length !== 1 || !ACTIONS.includes(action))
      throw wrongLine(`knowledge store takes one action: ${ACTIONS.join(", ")}.`);
    const planned =
      action === "verify" ||
      action === "restore" ||
      (action === "status" && values.backup === true);
    if (planned && values.plan === undefined) throw wrongLine("--plan is required.");
    if (action === "import" && values.from === undefined) throw wrongLine("--from is required.");
    if (action !== "verify" && values.check !== undefined)
      throw wrongLine("Only knowledge store verify takes --check.");
    const planId = values.plan!;
    const measured = measuredChecks(values.check ?? []);
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
    try {
      const context: KnowledgeStoreMigrationContext = {
        repositoryRoot: roots.executionRoot,
        evidenceRoot: roots.evidenceRoot,
        storage,
        forge: ghKnowledgeStoreMigrationForge(roots.executionRoot),
        ...(values.remote === undefined ? {} : { remote: values.remote }),
        ...(values.base === undefined ? {} : { baseBranch: values.base }),
      };
      switch (action) {
        case "status": {
          if (values.backup === true) {
            // ADR-0708: the one-way move's undo check; it reads the backup and the store only.
            const check = await checkKnowledgeStoreMigrationBackup(storage, { planId });
            output(io, json, check, formatKnowledgeStoreBackupCheck(check));
            return knowledgeStoreBackupWhole(check) ? 0 : 1;
          }
          const status = knowledgeStoreMigrationStatus(storage);
          output(
            io,
            json,
            status,
            `Knowledge authority: ${status.authority} · store v${status.storeVersion}${status.appliedPlanId === null ? "" : ` · applied plan ${status.appliedPlanId}`}\n${status.plans.map((plan) => `  ${plan.planId}: ${plan.phases.map((phase) => phase.phase).join(" → ")}`).join("\n")}${status.plans.length === 0 ? "" : "\n"}`,
          );
          return 0;
        }
        case "plan": {
          const result = await planKnowledgeStoreMigration(context, { record: true });
          output(io, json, result, formatKnowledgeStoreMigrationPlan(result));
          return result.blockers.length === 0 ? 0 : 1;
        }
        case "apply": {
          const result = await applyKnowledgeStoreMigration(
            context,
            values.plan === undefined ? {} : { planId: values.plan },
          );
          output(io, json, result, formatKnowledgeStoreApply(result));
          return result.verification.checks.every((check) => check.result === "passed") ? 0 : 1;
        }
        case "verify": {
          const result = await verifyKnowledgeStoreMigration(context, { planId, measured });
          output(
            io,
            json,
            result,
            `Knowledge store plan ${planId} verified:\n${formatKnowledgeStoreVerification(result)}\n`,
          );
          return result.checks.every((check) => check.result === "passed") ? 0 : 1;
        }
        case "restore": {
          const result = await restoreKnowledgeStoreMigration(context, { planId });
          output(io, json, result, formatKnowledgeStoreRestore(result));
          return result.state === "restore_declined" ? 1 : 0;
        }
        case "export": {
          const exported = await exportKnowledgeStore(storage);
          const path = resolve(
            io.cwd,
            values.output ??
              `${storage.manifest.projectId}-${exported.digest.slice("sha256:".length, "sha256:".length + 16)}.lervo-knowledge.json`,
          );
          await writeFile(path, exported.bytes, { mode: 0o600 });
          output(
            io,
            json,
            { path, digest: exported.digest, versions: exported.versions },
            `Exported ${exported.versions} version(s) as ${exported.digest} to ${path}\nOn the other host: lervo knowledge store import --from <that file>\n`,
          );
          return 0;
        }
        default: {
          const result = await importKnowledgeStore(
            storage,
            new Uint8Array(await readFile(resolve(io.cwd, values.from!))),
          );
          output(io, json, result, formatKnowledgeStoreImport(result));
          return 0;
        }
      }
    } finally {
      await storage.close();
    }
  } catch (error) {
    const blockers =
      error !== null && typeof error === "object" && "blockers" in error
        ? (error as { blockers: readonly { code: string; path: string }[] }).blockers
        : [];
    writeCommandError(io, error, { json, usage: knowledgeStoreMigrationUsage });
    if (!json && blockers.length > 0)
      io.stderr(`${blockers.map((blocker) => `  ${blocker.code}: ${blocker.path}`).join("\n")}\n`);
    return 1;
  }
}
