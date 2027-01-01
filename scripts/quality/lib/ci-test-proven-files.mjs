// Which test files a shard leaves out: an older pass proves them for its tree (ADR-1211), or the landing
// that follows runs them (ADR-1226).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { leftOutOn, readChoice } from "./ci-proof-choice-report.mjs";

/** The environment variable that names the choice of this run, and is empty when every file runs. */
export const CI_TEST_CHOICE = "LERVO_CI_TEST_CHOICE";

/** The files that the choice at `path` leaves out for the tree checked out at `root`; none without a path. */
export function testFilesLeftOut(root, path) {
  if (!path) return new Set();
  const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: root, encoding: "utf8" });
  return leftOutOn(readChoice(readFileSync(path, "utf8")), tree.trim());
}
