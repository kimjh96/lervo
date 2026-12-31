// Runs each named check script in this directory, and keeps going after one fails, so a job
// reports every check it holds. A `&&` chain stopped at the first failure: from #1421 until #1548,
// check-layout failed first on `main`, and check-image-viewer's own failure stayed hidden behind it
// (pli_d5510744). An option goes to the check named before it, so a suite plays a long check in two
// parts by naming it twice, with `--part=1/2` and `--part=2/2` (`check-part.mjs`). The checks run
// one after another, as they should on a person's machine. A CI job adds `--at-once=2`: that many
// run beside each other, in the order named, and every line says whose it is, since one
// scene leaves part of the runner's processors idle (ADR-1183). Exits 1 when any check failed, and
// names each one.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const AT_ONCE = /^--at-once=([1-9]\d*)$/u;

function refuse(reason) {
  console.error(`run-checks: ${reason}`);
  process.exit(2);
}

const here = dirname(fileURLToPath(import.meta.url));
const checks = [];
let atOnce = 1;
for (const arg of process.argv.slice(2))
  if (AT_ONCE.test(arg)) atOnce = Number(AT_ONCE.exec(arg)[1]);
  else if (arg.startsWith("--at-once")) refuse(`write --at-once=2, not ${arg}`);
  else if (!arg.startsWith("--")) checks.push({ name: arg, options: [] });
  else if (checks.length > 0) checks.at(-1).options.push(arg);
  else refuse(`name a check script before ${arg}`);
if (checks.length === 0) refuse("name at least one check script");

/** Passes `from` on line by line, each line under the name of the check that wrote it. */
function passOn(from, to, title) {
  createInterface({ input: from, crlfDelay: Infinity }).on("line", (line) => {
    to.write(`[${title}] ${line}\n`);
  });
}

/** Runs one check to its end, and resolves with how it failed, or with null. */
function run({ name, options }) {
  const title = [name, ...options].join(" ");
  const child = spawn(process.execPath, [join(here, name), ...options], {
    stdio: atOnce === 1 ? "inherit" : ["ignore", "pipe", "pipe"],
  });
  if (atOnce > 1) {
    passOn(child.stdout, process.stdout, title);
    passOn(child.stderr, process.stderr, title);
  }
  return new Promise((resolve) => {
    child.once("error", (error) => resolve(`${title} (${error.message})`));
    child.once("close", (code, signal) =>
      resolve(code === 0 ? null : `${title} (${signal ?? `exit ${code}`})`),
    );
  });
}

const outcomes = [];
let next = 0;
async function runInTurn() {
  while (next < checks.length) {
    const index = next;
    next += 1;
    outcomes[index] = await run(checks[index]);
  }
}
await Promise.all(Array.from({ length: atOnce }, runInTurn));

const failed = outcomes.filter((outcome) => outcome !== null);
if (failed.length > 0) {
  console.error(`checks failed (${failed.length} of ${checks.length}): ${failed.join(", ")}`);
  process.exitCode = 1;
} else console.log(`checks passed: ${checks.length} of ${checks.length}`);
