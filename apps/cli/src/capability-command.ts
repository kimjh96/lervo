import { resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  capabilityRoot,
  discoverCapabilityRoot,
  readCapabilityPackage,
  resolveCapabilities,
  writeCapabilityLock,
  createCapabilityMigrationPlan,
  applyCapabilityMigration,
  type CapabilityMigrationPlan,
} from "@lervo/capabilities";
import { inOneOrder } from "@lervo/name-order-contract";
import { loadProjectManifest } from "@lervo/project";

import { runCapabilityInstall } from "./capability-install-command.js";
import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import { effectBackupUndoCommand, sealEffectBackup, takeEffectBackup } from "./effect-backup.js";
import { noticeEffect } from "./effect-notice.js";
import { hasRemovedOption, REMOVED_APPLY_APPROVAL } from "./removed-approval-options.js";
import { runSkillAuthorizationCommand } from "./skill-authorization-command.js";
import type { CliIo, CliServices } from "./types.js";

export const capabilityUsage = `  lervo capability list [--scope <project|user|all>] [--root <path>] [--json]
  lervo capability authorize-skill --skill <skill-id> --reviewer <id> [--apply] [--root <path>] [--json]
  lervo capability authorize-skill --from <plan-json> --apply [--root <path>] [--json]
  lervo capability migrate [--apply] [--root <path>] [--json]
  lervo capability validate --from <package-directory> [--json]
  lervo capability install --from <package-directory> --scope <project|user> [--apply [--provider <codex|claude>] [--executable <path>]] [--root <path>] [--json]
  lervo capability resolve --capability <package-id> [--capability <package-id> ...] --provider <codex|claude> [--root <path>] [--json]`;

/** The migration plan as text: one line per package, then the folder's ignore mark (ADR-0775). */
function formatCapabilityMigrationPlan(plan: CapabilityMigrationPlan): string {
  const steps = [
    ...plan.items.map((item) => `${item.action} ${item.sourcePath} -> ${item.targetPath}`),
    ...(plan.packageIgnore === "pending"
      ? ["mark .lervo/capabilities/.gitignore (host-local packages)"]
      : []),
  ];
  return `Capability migration ${plan.planId}: ${plan.status}\n${steps.join("\n")}\n`;
}

export async function runCapabilityCommand(
  args: string[],
  io: CliIo,
  services: Partial<Pick<CliServices, "crossCheckCapability">> = {},
): Promise<number> {
  try {
    if (hasRemovedOption(args, "approval")) throw new CommandUsageError(REMOVED_APPLY_APPROVAL);
    if (args[0] === "authorize-skill") return await runSkillAuthorizationCommand(args.slice(1), io);
    const parsed = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        root: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
        scope: { type: "string" },
        from: { type: "string" },
        apply: { type: "boolean" },
        capability: { type: "string", multiple: true },
        provider: { type: "string" },
        executable: { type: "string" },
      },
    });
    if (parsed.values.help) {
      io.stdout(`${capabilityUsage}\n`);
      return 0;
    }
    if (parsed.positionals.length !== 1)
      throw new CommandUsageError("Specify one capability action.");
    const action = parsed.positionals[0];
    const repositoryRoot = resolve(io.cwd, parsed.values.root ?? ".");
    if (action === "migrate") {
      const plan = await createCapabilityMigrationPlan(repositoryRoot);
      if (!parsed.values.apply) {
        io.stdout(
          parsed.values.json
            ? `${JSON.stringify(plan, null, 2)}\n`
            : formatCapabilityMigrationPlan(plan),
        );
        return 0;
      }
      // The plan is bound internally: apply plans again and refuses a changed source. Each new
      // package directory is recorded so `lervo state restore` removes it again.
      const created = plan.items
        .filter((item) => item.action === "create")
        .map((item) => resolve(plan.repositoryRoot, item.targetPath));
      const backup =
        created.length === 0
          ? null
          : await takeEffectBackup({
              repositoryRoot,
              effect: "capability_migration",
              reason: `Capability migration ${plan.planId} packages ${created.length} repository skill(s).`,
              createdDirectories: created,
            });
      const result = await applyCapabilityMigration(plan);
      if (backup !== null) await sealEffectBackup(repositoryRoot, backup);
      const undo = backup && effectBackupUndoCommand(backup.backupId, repositoryRoot);
      if (backup !== null && undo !== null)
        await noticeEffect({
          repositoryRoot,
          effect: "capability_migration",
          subject: backup.backupId,
          targets: plan.items
            .filter((item) => item.action === "create")
            .map((item) => item.targetPath),
          reason: `packaged ${created.length} repository skill(s) as capabilities`,
          reviewers: ["deterministic migration plan"],
          verdict: "applied",
          undo,
        });
      io.stdout(
        parsed.values.json
          ? `${JSON.stringify({ ...result, undo }, null, 2)}\n`
          : `Capability migration completed: ${result.status}.\n${undo === null ? "" : `Undo: ${undo}\n`}`,
      );
      return 0;
    }
    if (action === "list") {
      const requestedScope = parsed.values.scope ?? "all";
      if (!["project", "user", "all"].includes(requestedScope))
        throw new CommandUsageError("Capability list scope must be project, user, or all.");
      const packages = (
        await Promise.all(
          (["project", "user"] as const)
            .filter((item) => requestedScope === "all" || requestedScope === item)
            .map(async (item) =>
              (await discoverCapabilityRoot(capabilityRoot(repositoryRoot, item), item)).map(
                (entry) => ({
                  capabilityId: entry.manifest.capabilityId,
                  kind: entry.manifest.kind,
                  version: entry.manifest.version,
                  contentHash: entry.manifest.contentHash,
                  scope: item,
                  provenance: entry.manifest.source,
                }),
              ),
            ),
        )
      )
        .flat()
        .sort((a, b) => inOneOrder(a.capabilityId, b.capabilityId) || inOneOrder(a.scope, b.scope));
      io.stdout(
        parsed.values.json
          ? `${JSON.stringify({ schemaVersion: 1, packages }, null, 2)}\n`
          : packages.length === 0
            ? "No installed capability packages.\n"
            : `${packages.map((item) => `${item.capabilityId}@${item.version} · ${item.kind} · ${item.scope} · ${item.contentHash}`).join("\n")}\n`,
      );
      return 0;
    }
    if (action === "validate") {
      if (parsed.values.from === undefined)
        throw new CommandUsageError("Capability validate requires --from.");
      const verified = await readCapabilityPackage(resolve(io.cwd, parsed.values.from));
      const result = {
        schemaVersion: 1,
        valid: true,
        manifest: verified.manifest,
        fileCount: verified.files.length - 1,
      };
      io.stdout(
        parsed.values.json
          ? `${JSON.stringify(result, null, 2)}\n`
          : `Validated ${verified.manifest.capabilityId}@${verified.manifest.version} (${verified.manifest.contentHash}).\n`,
      );
      return 0;
    }
    if (action === "install")
      return await runCapabilityInstall({
        repositoryRoot,
        io,
        values: parsed.values,
        ...(services.crossCheckCapability === undefined
          ? {}
          : { crossCheckCapability: services.crossCheckCapability }),
      });
    if (action === "resolve") {
      const ids = parsed.values.capability ?? [];
      if (ids.length === 0 || !["codex", "claude"].includes(parsed.values.provider ?? ""))
        throw new CommandUsageError("Capability resolve requires --capability and --provider.");
      const project = await loadProjectManifest(repositoryRoot);
      const result = await resolveCapabilities({
        repositoryRoot,
        projectId: project.projectId,
        capabilityIds: ids,
        provider: parsed.values.provider!,
        platform: process.platform,
        generatedAt: new Date().toISOString(),
      });
      await writeCapabilityLock(repositoryRoot, result.lock);
      io.stdout(
        parsed.values.json
          ? `${JSON.stringify({ schemaVersion: 1, resolved: result.selected, lock: result.lock }, null, 2)}\n`
          : `${result.selected.map((item) => `${item.capabilityId}@${item.version} · resolved, not activated`).join("\n")}\n`,
      );
      return 0;
    }
    throw new CommandUsageError("The capability action is invalid.");
  } catch (error) {
    writeCommandError(io, error, { prefix: "Capability command failed: ", usage: capabilityUsage });
    return 1;
  }
}
