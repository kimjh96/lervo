// Lists every part of this branch's change that can be taken out, takes each out alone, and prints
// the ones no test noticed (ADR-1090). It judges nothing: the author reads the list before review.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { checkoutState, gitIn } from "./lib/changed-lines.mjs";
import { partsReport } from "./lib/parts-report.mjs";
import { partsToTry } from "./lib/parts-to-try.mjs";
import { tryParts } from "./lib/parts-trial.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { values } = parseArgs({
  options: {
    base: { type: "string", default: "origin/main" },
    minutes: { type: "string", default: "20" },
    path: { type: "string", multiple: true, default: [""] },
  },
});
const limitMs = Number(values.minutes) * 60_000;
if (!(limitMs > 0))
  throw new Error("untried_parts_minutes_invalid: --minutes takes a number above 0.");

const git = gitIn(root);
const { files, notInGit } = await partsToTry({ git, root, base: values.base, paths: values.path });

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));
const before = await checkoutState(git);
const started = performance.now();
const results = await tryParts({
  root,
  files,
  limitMs,
  unchanged: async () => (await checkoutState(git)) === before,
  onFile: ({ file, parts, tried }) =>
    process.stderr.write(`${file}: tried ${tried.length} of ${parts.length}\n`),
});
const ms = performance.now() - started;
process.stdout.write(partsReport({ results, files, notInGit, ms }));
