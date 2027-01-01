// Says for each past failure whether proofs by functions would have run its test file again.
//   past-mark.mjs <output> <base> <head> <file>...
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { workspaceBuilders } from "./lib/ci-proof-build.mjs";
import { gitIn } from "./lib/ci-proof-git.mjs";
import { joinTries } from "./lib/ci-proof-marks.mjs";
import { workspaceEntries } from "./lib/ci-proof-modules.mjs";
import { readTries } from "./lib/ci-proof-tries.mjs";
import { readVitestAliases } from "./lib/ci-proof-vite.mjs";

const SAME_TOOLS = "same";
/** How much of a failure and of its mark the result names. */
const SHOWN_FAILURES = 3;
const SHOWN_CAUSES = 5;
const [output, base, head, ...files] = process.argv.slice(2);
const root = process.cwd();
const git = gitIn(root);
const [passTree, tree] = [base, head].map((commit) => git(["rev-parse", `${commit}^{tree}`]));
const tries = await readTries(resolve(output));
const entries = workspaceEntries(await readVitestAliases(root), root);
const builders = workspaceBuilders(root);

const markOf = ({ unknown, endedBy }) => {
  if (unknown !== undefined) return "unknown";
  return endedBy.length === 0 ? "skip" : "run";
};
const results = files.map((file) => {
  const entry = { file, tree, runtime: SAME_TOOLS, asked: Infinity };
  const passes = [{ run: 0, tree: passTree, runtime: SAME_TOOLS }];
  const { failed, passes: joined } = joinTries({
    entry: { ...entry, passes },
    tries,
    root,
    entries,
    builders,
  });
  const [{ outcomes, unknown, endedBy }] = joined;
  const names = (all) => all.map(({ result }) => result);
  return {
    file,
    base,
    head,
    onBase: names(outcomes),
    onHead: names(failed),
    failures: failed.flatMap(({ failures }) => failures).slice(0, SHOWN_FAILURES),
    mark: markOf(joined[0]),
    unknown,
    endedBy: endedBy?.slice(0, SHOWN_CAUSES),
  };
});
writeFileSync(resolve(output, "marks.json"), `${JSON.stringify(results, null, 2)}\n`);
for (const result of results) process.stdout.write(`PAST ${JSON.stringify(result)}\n`);
