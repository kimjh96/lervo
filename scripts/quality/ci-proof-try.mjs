#!/usr/bin/env node
// Runs the failed test files of one tree again (ADR-1183, step 3). PROOF_TREE names the tree and the
// files. It is started from a copy of main's scripts, since the tree under test can be older, so it
// loads nothing that has to be installed.
//
//   checkout <output>  Puts the tree in the checkout, or writes to <output> why it cannot.
//   run <output>       Runs the files three times, each with its ledger and its function record.
import { appendFile } from "node:fs/promises";
import { resolve } from "node:path";

import { gitIn } from "./lib/ci-proof-git.mjs";
import { TRY_FAILED, checkOutTree, refuseTry, runTries } from "./lib/ci-proof-tries.mjs";

const [command, output] = process.argv.slice(2);
const root = process.cwd();
const directory = resolve(output);
const wanted = JSON.parse(process.env.PROOF_TREE);

async function checkOut() {
  // What is here until the files ran says that the job ended before.
  await refuseTry(directory, wanted.tree, TRY_FAILED.cutOff);
  const same = checkOutTree({ git: gitIn(root), ...wanted });
  if (!same) await refuseTry(directory, wanted.tree, TRY_FAILED.otherTree);
  await appendFile(process.env.GITHUB_OUTPUT, `same=${same}\n`);
}

const commands = { checkout: checkOut, run: () => runTries({ root, directory, ...wanted }) };
if (commands[command] === undefined) throw new Error("ci_proof_try_usage");
await commands[command]();
