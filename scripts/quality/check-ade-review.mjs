import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  checklistItems,
  checklistPath,
  isInterfacePath,
  reviewProblems,
  sectionHeading,
} from "./lib/ade-review.mjs";

// Checks a pull request body's answers to the ADE review checklist. CI passes the body through
// PULL_REQUEST_BODY and the base and head revisions; locally, pass --body-file and --base.
const repositoryRoot = resolve(import.meta.dirname, "../..");
const { values } = parseArgs({
  options: {
    "body-file": { type: "string" },
    base: { type: "string" },
    head: { type: "string", default: "HEAD" },
  },
});

if (values.base === undefined) {
  process.stderr.write("ADE review check needs --base <revision>.\n");
  process.exit(2);
}
const body =
  values["body-file"] === undefined
    ? (process.env.PULL_REQUEST_BODY ?? "")
    : readFileSync(values["body-file"], "utf8");
const changed = execFileSync(
  "git",
  ["diff", "--name-only", "--no-renames", `${values.base}...${values.head}`],
  { cwd: repositoryRoot, encoding: "utf8" },
)
  .split("\n")
  .filter(Boolean);
const interfaceFiles = changed.filter(isInterfacePath);
const items = checklistItems(readFileSync(resolve(repositoryRoot, checklistPath), "utf8"));
const problems = reviewProblems({ body, items, required: interfaceFiles.length > 0 });

if (problems.length > 0) {
  process.stderr.write(
    `ADE review failed (${problems.length}); see ${checklistPath}:\n${problems.map((problem) => `  - ${problem}`).join("\n")}\n`,
  );
  process.exitCode = 1;
} else if (interfaceFiles.length === 0) {
  process.stdout.write(`ADE review not required: no interface file changed.\n`);
} else {
  process.stdout.write(
    `ADE review answered: ${items.length} items in "${sectionHeading}" for ${interfaceFiles.length} interface files.\n`,
  );
}
