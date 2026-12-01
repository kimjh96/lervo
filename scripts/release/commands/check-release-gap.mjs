import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { inspectReleaseGap } from "../lib/release-gap.mjs";

// Exits 0 only when merging into main cannot supersede a prepared release before its tag.
try {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    strict: true,
    options: {
      root: { type: "string" },
      main: { type: "string" },
      "head-ref": { type: "string" },
      json: { type: "boolean" },
    },
  });
  const gap = await inspectReleaseGap({
    repositoryRoot: resolve(values.root ?? "."),
    mainRef: values.main ?? "origin/main",
    headRef: values["head-ref"] ?? null,
  });
  process.stdout.write(
    values.json
      ? `${JSON.stringify(gap, null, 2)}\n`
      : gap.status === "gap"
        ? `Release gap: main carries ${gap.version} without ${gap.tag}; hold merges until the tag exists.\n`
        : `Release gap: ${gap.status} (${gap.reason}).\n`,
  );
  if (gap.status !== "clear") process.exitCode = 1;
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
