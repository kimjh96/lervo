// Lists every part of this branch's change that can be taken out, takes each out alone, and prints
// the ones no test noticed (ADR-1090). It judges nothing: the author reads the list before review.
//
//   node scripts/quality/untried-parts.mjs [--base <commit> | --since <commit>]
//     [--path <part of a path>]... [--minutes <n>] [--within <minutes>] [--here]
//
// The change is what the checkout holds since it left `--base`, `origin/main` unless named. `--since`
// names the commit to compare with itself: a runner takes the one the asking checkout found, since a
// merge that is not pushed is no part of the runner's history.
//
// It runs on CI, since its tests write more files than this Mac's file event service frees (ADR-1142),
// and asks for that as `repeat-tests.mjs` does: when few checks wait for a runner, and with the checkout
// as it is now. Run it as a Lervo wait: `lervo work wait <item> --run -- node scripts/quality/untried-parts.mjs`.
// `--here` runs it on this Mac. It ends with 0 when it gave the list, and with 2 when CI gave none.
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { gitIn } from "./lib/changed-lines.mjs";
import { checkoutGit, withCiLogin } from "./lib/ci-request-login.mjs";
import { copyCheckout } from "./lib/checkout-copy.mjs";
import { confinedTo } from "./lib/confined-process.mjs";
import { partsReport } from "./lib/parts-report.mjs";
import { askTrial } from "./lib/parts-request.mjs";
import { partsToTry } from "./lib/parts-to-try.mjs";
import { openTrialChild, TRIAL_CHILD, tryParts } from "./lib/parts-trial.mjs";
import { orNoResult } from "./lib/repeat-tests-request.mjs";
import { startTestRun } from "./lib/test-run-directory.mjs";

/** Longer than a trial takes, and short enough that a review does not wait for hours. */
const DEFAULT_WITHIN_MINUTES = "60";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { values } = parseArgs({
  options: {
    base: { type: "string", default: "origin/main" },
    since: { type: "string" },
    minutes: { type: "string", default: "20" },
    path: { type: "string", multiple: true, default: [""] },
    within: { type: "string", default: DEFAULT_WITHIN_MINUTES },
    here: { type: "boolean", default: false },
  },
});
const [minutes, within] = [Number(values.minutes), Number(values.within)];
for (const [name, value] of Object.entries({ minutes, within }))
  if (!(value > 0) || value === Infinity)
    throw new Error(`untried_parts_${name}_invalid: --${name} takes a number above 0.`);
const since = values.since ?? (await gitIn(root)("merge-base", values.base, "HEAD")).trim();
await (values.here ? tryHere() : askCi());

async function askCi() {
  const log = (line) => process.stderr.write(`${new Date().toISOString()} ${line}\n`);
  const { exitCode, text } = await orNoResult(() =>
    withCiLogin(root, (login) =>
      askTrial({
        ...login,
        git: checkoutGit(root),
        id: randomUUID().slice(0, 8),
        since,
        minutes,
        paths: values.path,
        withinMs: within * 60_000,
        log,
      }),
    ),
  );
  process.stdout.write(`${text}\n`);
  process.exitCode = exitCode;
}

async function tryHere() {
  // A second signal must not end the program while it removes the copy. What a killed run leaves is
  // removed when the next test run or trial starts.
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));
  const { directory: place } = await startTestRun();
  process.once("exit", () => rmSync(place, { recursive: true, force: true }));
  const [copy, folder] = [join(place, "checkout"), join(place, "t")];
  await mkdir(folder);
  const launch = await confinedTo({ folder, outside: join(place, "outside") });
  await copyCheckout(root, copy);
  const { files, notInGit } = await partsToTry({
    git: gitIn(copy),
    root: copy,
    since,
    paths: values.path,
  });

  const started = performance.now();
  const results = await tryParts({
    files,
    limitMs: minutes * 60_000,
    open: () => openTrialChild(copy, launch, join(copy, relative(root, TRIAL_CHILD))),
    onFile: ({ file, parts, tried }) =>
      process.stderr.write(`${file}: tried ${tried.length} of ${parts.length}\n`),
  });
  const ms = performance.now() - started;
  process.stdout.write(partsReport({ results, files, notInGit, ms }));
}
