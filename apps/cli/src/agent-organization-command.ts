import { resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  bindAgentOrganizationTeam,
  inspectAgentOrganization,
  changeAgentOrganizationTeamKind,
} from "./agent-organization-runtime-binding.js";
import { CommandUsageError, writeCommandError } from "./command-error-output.js";
import type { CliIo } from "./types.js";

export const agentOrganizationUsage = [
  "  lervo organization inspect [--root <path>] [--json]",
  "  lervo organization bind-team --organization <id> --team <id> --kind <central|project> --write [--root <path>] [--json]",
  "  lervo organization set-team-kind --organization <id> --team <id> --kind <central|project> --write [--root <path>] [--json]",
].join("\n");

function identifier(value: string | undefined, kind: "organization" | "team"): string {
  const pattern =
    kind === "organization"
      ? /^org_[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/u
      : /^team_[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/u;
  if (value === undefined || !pattern.test(value)) {
    throw new CommandUsageError(`The ${kind} ID is invalid.`);
  }
  return value;
}

export async function runAgentOrganizationCommand(args: string[], io: CliIo): Promise<number> {
  try {
    return await runOrganizationAction(args, io);
  } catch (error) {
    writeCommandError(io, error, { json: args.includes("--json"), usage: agentOrganizationUsage });
    return 1;
  }
}

async function runOrganizationAction(args: string[], io: CliIo): Promise<number> {
  const parsed = parseArgs({
    args,
    strict: true,
    allowPositionals: true,
    options: {
      root: { type: "string" },
      json: { type: "boolean" },
      write: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      organization: { type: "string" },
      team: { type: "string" },
      kind: { type: "string" },
    },
  });
  if (parsed.values.help) {
    io.stdout(`${agentOrganizationUsage}\n`);
    return 0;
  }
  if (parsed.positionals.length !== 1)
    throw new CommandUsageError("The organization action is invalid.");
  const action = parsed.positionals[0];
  const root = resolve(io.cwd, parsed.values.root ?? ".");
  if (action === "inspect") {
    if (parsed.values.write) throw new CommandUsageError("Organization inspection is read-only.");
    const current = await inspectAgentOrganization(root);
    io.stdout(
      parsed.values.json
        ? `${JSON.stringify(current, null, 2)}\n`
        : `${current.team === null ? "No organization team binding." : `${current.team.organizationId} · ${current.team.teamId} · ${current.memberships.length} agents · ${current.deployments.length} deployments`}\n`,
    );
    return 0;
  }
  if (action === "bind-team") {
    if (!parsed.values.write || !["central", "project"].includes(parsed.values.kind ?? "")) {
      throw new CommandUsageError(
        "Organization team binding requires exact IDs, kind, and --write.",
      );
    }
    const result = await bindAgentOrganizationTeam({
      root,
      organizationId: identifier(parsed.values.organization, "organization"),
      teamId: identifier(parsed.values.team, "team"),
      teamKind: parsed.values.kind as "central" | "project",
    });
    io.stdout(
      parsed.values.json
        ? `${JSON.stringify(result, null, 2)}\n`
        : `Bound ${result.team!.organizationId}/${result.team!.teamId} as ${result.team!.teamKind}.\n`,
    );
    return 0;
  }
  if (action === "set-team-kind") {
    if (!parsed.values.write || !["central", "project"].includes(parsed.values.kind ?? "")) {
      throw new CommandUsageError(
        "Organization team reclassification requires exact IDs, kind, and --write.",
      );
    }
    const result = await changeAgentOrganizationTeamKind({
      root,
      organizationId: identifier(parsed.values.organization, "organization"),
      teamId: identifier(parsed.values.team, "team"),
      teamKind: parsed.values.kind as "central" | "project",
    });
    io.stdout(
      parsed.values.json
        ? `${JSON.stringify(result, null, 2)}\n`
        : `Classified ${result.team!.organizationId}/${result.team!.teamId} as ${result.team!.teamKind}.\n`,
    );
    return 0;
  }
  throw new CommandUsageError("The organization action is invalid.");
}
