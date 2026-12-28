// Fails when the ADE's versions disagree or its release notes name another version (ADR-0615).
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { checkAdeRelease } from "../lib/ade-release.mjs";

try {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: { json: { type: "boolean" } },
  });
  const report = await checkAdeRelease(resolve(positionals[0] ?? "."));
  process.stdout.write(
    values.json
      ? `${JSON.stringify(report, null, 2)}\n`
      : report.valid
        ? `ADE release files agree on ${report.version}; ${report.pending} intent(s) pending.\n`
        : `${report.diagnostics.join("\n")}\n`,
  );
  if (!report.valid) process.exitCode = 1;
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
