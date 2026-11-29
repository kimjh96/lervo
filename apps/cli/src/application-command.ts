import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { serveCoreLinkOverStandardStreams } from "./application-serve-command.js";
import { asCliResident } from "./cli-resident-record.js";
import { formatOperatingAttention } from "./operating-attention-format.js";
import { inspectOperatingAttention } from "./operating-attention-inspection.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo, CliServices } from "./types.js";

export const applicationUsage = `  lervo application attention [--root <path>] [--json]
  lervo application serve --stdio`;

type ApplicationServices = Pick<CliServices, "inspectOperatingAttention">;

export async function runApplicationCommand(
  args: string[],
  io: CliIo,
  services: ApplicationServices = { inspectOperatingAttention },
): Promise<number> {
  try {
    const parsed = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
        root: { type: "string" },
        stdio: { type: "boolean" },
      },
    });
    if (parsed.values.help) {
      io.stdout(`${applicationUsage}\n`);
      return 0;
    }
    if (parsed.positionals.length === 1 && parsed.positionals[0] === "serve") {
      if (parsed.values.stdio !== true) throw new Error("lervo application serve needs --stdio.");
      return await asCliResident("application_serve", serveCoreLinkOverStandardStreams);
    }
    if (parsed.positionals.length !== 1 || parsed.positionals[0] !== "attention") {
      throw new Error("The application action is invalid.");
    }
    // The repository's attention, with this checkout's workstream (ADR-0633).
    const roots = await resolveCommandRoots(resolve(io.cwd, parsed.values.root ?? "."));
    const report = await services.inspectOperatingAttention({
      repositoryRoot: roots.evidenceRoot,
      checkoutRoot: roots.executionRoot,
    });
    io.stdout(
      parsed.values.json
        ? `${JSON.stringify(report, null, 2)}\n`
        : formatOperatingAttention(report),
    );
    return 0;
  } catch (error) {
    io.stderr(
      `Application command failed: ${error instanceof Error ? error.message : String(error)}\n${applicationUsage}\n`,
    );
    return 1;
  }
}
