#!/usr/bin/env node
// Writes which test files of the checked-out tree no earlier pass proves (ADR-1211), and reports it.
//
// With `LERVO_CI_TEST_CHOICE_DECIDES=true` it also says which shards run the others.
//
//   ci-proof-choose.mjs <output>
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  CARRIED_FILE,
  CHOICE_FILE,
  choiceMarkdown,
  choiceRecord,
  leavesOut,
  shardsOf,
} from "./lib/ci-proof-choice-report.mjs";
import { makeProofChoice } from "./lib/ci-proof-choice-run.mjs";
import { gitIn, proofGit } from "./lib/ci-proof-git.mjs";
import { workspaceBuilders } from "./lib/ci-proof-build.mjs";
import { workspaceEntries } from "./lib/ci-proof-modules.mjs";
import { runtimeOf } from "./lib/ci-proof-run-ledgers.mjs";
import { packProofSet } from "./lib/ci-proof-set.mjs";
import { readProofSets } from "./lib/ci-proof-sources.mjs";
import { readVitestAliases } from "./lib/ci-proof-vite.mjs";
import { readCiTestDurationProfile } from "./lib/ci-test-duration-profile.mjs";
import { readCiTestLedgerStart, readCiTestRun } from "./lib/ci-test-ledger-output.mjs";
import { readCiTestHistoryApi } from "./lib/ci-test-shadow-history-github.mjs";
import { CI_TEST_SHARD_COUNT } from "./lib/ci-test-shard-jobs.mjs";
import { failedBelow, gitPort } from "./lib/main-red-marker.mjs";
import { proofStopFor } from "./lib/proof-stop.mjs";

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
const { sets, choice, carried } = await makeProofChoice({
  root,
  git: proofGit({ git: gitIn(root) }),
  branch: env.BRANCH,
  head: env.HEAD_SHA,
  tested,
  runtime: runtimeOf(await readCiTestLedgerStart(root, {})),
  entries: workspaceEntries(await readVitestAliases(root), root),
  builders: workspaceBuilders(root),
  files,
  readSets: (places) =>
    readProofSets({
      repository: env.GITHUB_REPOSITORY,
      places,
      directory: resolve(env.RUNNER_TEMP, SETS_DIRECTORY),
      request: readCiTestHistoryApi,
    }),
  readRed: () => failedBelow(gitPort(root), revision),
  readStop: () => proofStopFor(gitPort(root), revision)?.detail ?? null,
});
const record = choiceRecord({
  tested,
  sets,
  files,
  choice,
  units: env.TEST_UNITS ? JSON.parse(env.TEST_UNITS) : null,
  landingFollows: env.LANDING_FOLLOWS === "true",
  profile: readCiTestDurationProfile(
    JSON.parse(env.LERVO_CI_TEST_PROFILE || (await readFile(COMMITTED_PROFILE, "utf8"))),
  ),
});
await mkdir(output, { recursive: true });
await writeFile(resolve(output, CHOICE_FILE), JSON.stringify(record));
if (carried !== null) await writeFile(resolve(output, CARRIED_FILE), await packProofSet(carried));
const decides = env.LERVO_CI_TEST_CHOICE_DECIDES === "true";
await appendFile(env.GITHUB_STEP_SUMMARY, choiceMarkdown(record, decides));
if (decides)
  await appendFile(
    env.GITHUB_OUTPUT,
    `shards=${JSON.stringify(shardsOf(record, CI_TEST_SHARD_COUNT))}\nleaves_out=${leavesOut(record)}\n`,
  );
