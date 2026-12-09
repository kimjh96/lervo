// Runs each named check script in this directory in turn, and keeps going after one fails, so a job
// reports every check it holds. A `&&` chain stopped at the first failure: from #1421 until #1548,
// check-layout failed first on `main`, and check-image-viewer's own failure stayed hidden behind it
// (pli_d5510744). Exits 1 when any check failed, and names each one.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const names = process.argv.slice(2);
if (names.length === 0) {
  console.error("run-checks: name at least one check script");
  process.exit(2);
}

const failed = [];
for (const name of names) {
  const result = spawnSync(process.execPath, [join(here, name)], { stdio: "inherit" });
  if (result.status !== 0) failed.push(`${name} (${result.signal ?? `exit ${result.status}`})`);
}
if (failed.length > 0) {
  console.error(`checks failed (${failed.length} of ${names.length}): ${failed.join(", ")}`);
  process.exit(1);
}
console.log(`checks passed: ${names.length} of ${names.length}`);
