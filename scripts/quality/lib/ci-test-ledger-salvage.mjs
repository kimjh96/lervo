import { execFileSync } from "node:child_process";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  CI_TEST_LEDGER_FOLDER,
  CI_TEST_LEDGER_RESULTS,
  CI_TEST_LEDGER_START,
  writeCiTestLedger,
} from "./ci-test-ledger-output.mjs";

/**
 * Salvages the ledger of a shard cancelled before its run ended (ADR-0565). The reporter wrote
 * the shard's start, with its toolchain digest G, and one result line per finished file; this
 * turns them into a partial ledger so the failures the shard saw still revoke reuse. Without a
 * start record there is no G to compare, so nothing is written and the shard stays without a
 * ledger, which keeps the history incomplete.
 */

/**
 * Parses the appended result lines. Only the last line may be cut off mid-write, so only it is
 * dropped when unreadable; an unreadable earlier line makes the whole file unreadable.
 */
export function readCiTestLedgerResultLines(text) {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const results = [];
  for (const [position, line] of lines.entries()) {
    try {
      results.push(JSON.parse(line));
    } catch (error) {
      if (position === lines.length - 1) break;
      throw new Error("ci_test_ledger_results_unreadable", { cause: error });
    }
  }
  return results;
}

async function readOptional(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

/** The path of the shard's ledger, or `null` when it left none. */
async function ledgerPath(directory) {
  try {
    const name = (await readdir(resolve(directory, CI_TEST_LEDGER_FOLDER))).find((each) =>
      each.endsWith(".json"),
    );
    return name === undefined ? null : resolve(directory, CI_TEST_LEDGER_FOLDER, name);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Marks a ledger that names no failed file although its shard's tests failed: the end of the run, such
 * as a global teardown, comes after the ledger.
 */
async function markUnnamedFailure(path) {
  const ledger = JSON.parse(await readFile(path, "utf8"));
  if (ledger.unnamedFailure || ledger.files.some(({ result }) => result === "failed"))
    return { status: "not_needed" };
  await writeFile(path, `${JSON.stringify({ ...ledger, unnamedFailure: true })}\n`);
  return { status: "marked" };
}

/**
 * Returns `written`, `marked`, `not_needed` or `no_start`, with the summary line when written.
 * `testsFailed`: whether the step that ran the tests failed.
 */
export async function salvageCiTestLedger({ root, directory, testsFailed }) {
  const written = await ledgerPath(directory);
  if (written !== null) return testsFailed ? markUnnamedFailure(written) : { status: "not_needed" };
  const startText = await readOptional(resolve(directory, CI_TEST_LEDGER_START));
  if (startText === null) return { status: "no_start" };
  const { toolchain, shard } = JSON.parse(startText);
  if (typeof toolchain?.digest !== "string" || !Number.isSafeInteger(shard?.index))
    throw new Error("ci_test_ledger_start_invalid");
  const results = readCiTestLedgerResultLines(
    (await readOptional(resolve(directory, CI_TEST_LEDGER_RESULTS))) ?? "",
  );
  const tracked = new Set(
    execFileSync("git", ["ls-files", "-z"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    })
      .split("\0")
      .filter(Boolean),
  );
  const summary = await writeCiTestLedger({
    root,
    directory,
    results,
    tracked,
    toolchain,
    shard,
    partial: true,
  });
  return { status: "written", summary };
}
