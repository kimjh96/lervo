// Which test files a shard leaves out, because an older pass proves them for its tree (ADR-1211).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { provenFor, readChoice } from "./ci-proof-choice-report.mjs";

/** The environment variable that names the choice of this run, and is empty when every file runs. */
export const CI_TEST_CHOICE = "LERVO_CI_TEST_CHOICE";

/** The files that the choice at `path` proves for the tree checked out at `root`; none without a path. */
export function provenTestFiles(root, path) {
  if (!path) return new Set();
  const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: root, encoding: "utf8" });
  return provenFor(readChoice(readFileSync(path, "utf8")), tree.trim());
}
