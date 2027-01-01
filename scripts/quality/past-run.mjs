// Runs the files of one side of a past failure three times, recorded.
//   past-run.mjs <output> <commit> <file>...
import { resolve } from "node:path";

import { gitIn } from "./lib/ci-proof-git.mjs";
import { runTries } from "./lib/ci-proof-tries.mjs";

const [output, commit, ...files] = process.argv.slice(2);
const root = process.cwd();
const tree = gitIn(root)(["rev-parse", `${commit}^{tree}`]);
await runTries({ root, directory: resolve(output, tree), tree, files });
