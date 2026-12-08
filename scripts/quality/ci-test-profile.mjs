import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { readCiTestDurationProfile } from "./lib/ci-test-duration-profile.mjs";
import { readCiTestLedgerRun } from "./lib/ci-test-ledger-runs.mjs";
import {
  readCiTestProfileStore,
  readCiTestStoredProfile,
  recordCiTestProfileRun,
} from "./lib/ci-test-profile-store.mjs";

// The measured shard placement profile (ADR-0779). Neither command ever fails a run: placement
// changes which shard runs a file, never which files run or the verdict.
//   ci-test-profile.mjs select <store directory>
//     The plan hands the stored profile to every shard as the `testProfile` output, or an empty
//     one, which leaves the committed profile in place.
//   ci-test-profile.mjs record <ledger directory> <store directory>
//     A main run adds its own times to the store and rebuilds the profile; `recorded=true` tells
//     the next step to save the store.
const [command, ...paths] = process.argv.slice(2);
const committedPath = resolve(import.meta.dirname, "ci-test-durations.json");

async function output(name, value) {
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

async function summary(text) {
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, text);
  process.stdout.write(text);
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function select(storeDirectory) {
  const stored = await readJson(resolve(storeDirectory, "profile.json"));
  if (stored === undefined) {
    await output("testProfile", "");
    await summary("Test placement: the committed profile; no main run has stored one.\n");
    return;
  }
  const profile = readCiTestStoredProfile(stored);
  await output("testProfile", JSON.stringify(profile));
  const runs = profile.sources.map(({ runId }) => runId).join(", ");
  await summary(`Test placement: the profile measured on main runs ${runs}.\n`);
}

async function record(ledgerDirectory, storeDirectory) {
  const committed = readCiTestDurationProfile(JSON.parse(await readFile(committedPath, "utf8")));
  // A failed record saves nothing, so every later main run would restore the same store: a store
  // that does not parse or validate starts again instead of freezing the profile.
  let runs = [];
  try {
    const stored = await readJson(resolve(storeDirectory, "runs.json"));
    if (stored !== undefined) runs = readCiTestProfileStore(stored);
  } catch (error) {
    process.stdout.write(`The stored test times were not read and start again: ${error.message}\n`);
  }
  const { store, profile, unprofiled } = recordCiTestProfileRun({
    runs,
    run: await readCiTestLedgerRun(ledgerDirectory),
    committed,
    observedAt: new Date().toISOString().slice(0, 10),
  });
  await mkdir(storeDirectory, { recursive: true });
  await writeFile(resolve(storeDirectory, "runs.json"), `${JSON.stringify(store)}\n`);
  await writeFile(resolve(storeDirectory, "profile.json"), `${JSON.stringify(profile)}\n`);
  await output("recorded", "true");
  const sources = profile.sources.map(({ runId }) => runId).join(", ");
  let text = `Test placement profile rebuilt from main runs ${sources}: ${Object.keys(profile.weights).length} files, default ${profile.defaultWeight} ms.\n`;
  if (unprofiled.length > 0) {
    text += `\nFiles of at least 30 s that the committed profile lacks; the stored profile places them by these times:\n\n`;
    for (const { path, time } of unprofiled)
      text += `- \`${path}\`: ${Math.round(time / 1000)} s\n`;
  }
  await summary(text);
}

try {
  if (command === "select" && paths.length === 1) await select(paths[0]);
  else if (command === "record" && paths.length === 2) await record(paths[0], paths[1]);
  else throw new Error("ci_test_profile_usage");
} catch (error) {
  // An empty output leaves the committed profile; a record that fails saves nothing.
  if (command === "select") await output("testProfile", "");
  process.stdout.write(
    `::warning::Test placement profile not ${command === "record" ? "recorded" : "read"}: ${error?.message ?? error}\n`,
  );
}
