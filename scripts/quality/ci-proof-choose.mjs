#!/usr/bin/env node
// Writes which test files of the checked-out tree no earlier pass proves (ADR-1211), and reports it.
//
//   ci-proof-choose.mjs <output>
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { CHOICE_FILE, choiceMarkdown, choiceRecord } from "./lib/ci-proof-choice-report.mjs";
import { makeProofChoice } from "./lib/ci-proof-choice-run.mjs";
import { gitIn, proofGit } from "./lib/ci-proof-git.mjs";
import { workspaceEntries } from "./lib/ci-proof-modules.mjs";
import { runtimeOf } from "./lib/ci-proof-run-ledgers.mjs";
import { readProofSets } from "./lib/ci-proof-sources.mjs";
import { readVitestAliases } from "./lib/ci-proof-vite.mjs";
import { readCiTestDurationProfile } from "./lib/ci-test-duration-profile.mjs";
import { readCiTestLedgerStart, readCiTestRun } from "./lib/ci-test-ledger-output.mjs";
import { readCiTestHistoryApi } from "./lib/ci-test-shadow-history-github.mjs";
import { failedBelow, gitPort } from "./lib/main-red-marker.mjs";

const COMMITTED_PROFILE = new URL("ci-test-durations.json", import.meta.url);
/** Where the sets are unpacked, below the temporary directory of the job. */
const SETS_DIRECTORY = "lervo-ci-proof-sets";
const CONFIGURATION = "--config=scripts/quality/ci-vitest.config.mjs";

const [output] = process.argv.slice(2);
if (output === undefined)
  throw new Error(
    "ci_proof_choose_usage: it needs the directory to write the choice to. Run ci-proof-choose.mjs <output>.",
  );
const root = process.cwd();
const { env } = process;

const { id, revision, tree, parents } = readCiTestRun(root, { index: 0, count: 0 });
const tested = { run: Number(id), revision, tree, parents };
const listed = execFileSync("pnpm", ["exec", "vitest", "list", "--filesOnly", CONFIGURATION], {
  cwd: root,
  encoding: "utf8",
});
const files = listed.split("\n").filter(Boolean);
const { sets, choice } = await makeProofChoice({
  root,
  git: proofGit({ git: gitIn(root) }),
  branch: env.BRANCH,
  head: env.HEAD_SHA,
  tested,
  runtime: runtimeOf(await readCiTestLedgerStart(root, {})),
  entries: workspaceEntries(await readVitestAliases(root), root),
  files,
  readSets: (places) =>
    readProofSets({
      repository: env.GITHUB_REPOSITORY,
      places,
      directory: resolve(env.RUNNER_TEMP, SETS_DIRECTORY),
      request: readCiTestHistoryApi,
    }),
  readRed: () => failedBelow(gitPort(root), revision),
});
const record = choiceRecord({
  tested,
  sets,
  files,
  choice,
  units: env.TEST_UNITS ? JSON.parse(env.TEST_UNITS) : null,
  profile: readCiTestDurationProfile(
    JSON.parse(env.LERVO_CI_TEST_PROFILE || (await readFile(COMMITTED_PROFILE, "utf8"))),
  ),
});
await mkdir(output, { recursive: true });
await writeFile(resolve(output, CHOICE_FILE), JSON.stringify(record));
await appendFile(env.GITHUB_STEP_SUMMARY, choiceMarkdown(record));
