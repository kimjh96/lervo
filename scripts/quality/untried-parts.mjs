// Lists every part of this branch's change that can be taken out, takes each out alone, and prints
// the ones no test noticed (ADR-1090). It judges nothing: the author reads the list before review.
import { rmSync } from "node:fs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { gitIn } from "./lib/changed-lines.mjs";
import { copyCheckout } from "./lib/checkout-copy.mjs";
import { confinedTo } from "./lib/confined-process.mjs";
import { partsReport } from "./lib/parts-report.mjs";
import { partsToTry } from "./lib/parts-to-try.mjs";
import { openTrialChild, TRIAL_CHILD, tryParts } from "./lib/parts-trial.mjs";
import { testTemporaryDirectory } from "./lib/test-run-directory.mjs";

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

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));
const place = await mkdtemp(join(testTemporaryDirectory(), "lervo-parts-"));
process.once("exit", () => rmSync(place, { recursive: true, force: true }));
const [copy, folder] = [join(place, "checkout"), join(place, "t")];
await mkdir(folder);
const launch = await confinedTo({ folder, outside: join(place, "outside") });
// The copy does not hold the branch `base` names, but every commit.
const base = (await gitIn(root)("merge-base", values.base, "HEAD")).trim();
await copyCheckout(root, copy);
const { files, notInGit } = await partsToTry({
  git: gitIn(copy),
  root: copy,
  base,
  paths: values.path,
});

const started = performance.now();
const results = await tryParts({
  files,
  limitMs,
  open: () => openTrialChild(copy, launch, join(copy, relative(root, TRIAL_CHILD))),
  onFile: ({ file, parts, tried }) =>
    process.stderr.write(`${file}: tried ${tried.length} of ${parts.length}\n`),
});
const ms = performance.now() - started;
process.stdout.write(partsReport({ results, files, notInGit, ms }));
