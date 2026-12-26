// The pre-push check that each new decision record of `--base..--head` has its number alone
// (ADR-0999).
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { refusedNumbers } from "./lib/decision-number-claims.mjs";
import { decisionNumberGit } from "./lib/decision-number-git.mjs";
import { checkRangeMissingText, refusedText } from "./lib/decision-number-text.mjs";

const text = { type: "string" };
const { values } = parseArgs({
  options: { base: text, head: text, remote: text, "default-branch": text },
});
const { base, head, remote, "default-branch": defaultBranch } = values;
if ([base, head, remote, defaultBranch].includes(undefined)) {
  process.stderr.write(checkRangeMissingText);
  process.exitCode = 1;
} else {
  const git = decisionNumberGit(resolve("."));
  const refused = await refusedNumbers({ git, remote, defaultBranch, base, head });
  if (refused.length > 0) {
    process.stderr.write(refusedText(refused));
    process.exitCode = 1;
  }
}
