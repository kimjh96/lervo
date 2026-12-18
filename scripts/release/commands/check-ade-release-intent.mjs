// Fails when a change to the ADE's behavior carries no ADE release intent (ADR-0615).
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { inspectAdeReleaseIntent } from "../lib/ade-release-intent-check.mjs";

try {
  const parsed = parseArgs({
    args: process.argv.slice(2),
    strict: true,
    options: {
      base: { type: "string" },
      root: { type: "string" },
      json: { type: "boolean" },
    },
  });
  const report = await inspectAdeReleaseIntent({
    repositoryRoot: resolve(parsed.values.root ?? "."),
    ...(parsed.values.base === undefined ? {} : { baseRevision: parsed.values.base }),
  });
  process.stdout.write(
    parsed.values.json
      ? `${JSON.stringify(report, null, 2)}\n`
      : `ADE release intent: ${report.disposition}; ADE behavior paths ${report.behaviorPaths.length} of ${report.comparison.changedPathCount} changed.${report.valid ? "" : ` missing_ade_release_intent: add one with node scripts/release/commands/create-release-intent.mjs --target ade. First path: ${report.behaviorPaths[0]}.`}\n`,
  );
  if (!report.valid) process.exitCode = 1;
} catch (error) {
  process.stderr.write(
    `ade_release_intent_check_failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
