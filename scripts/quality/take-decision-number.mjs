// Takes the next free number for a decision record before it is written, and prints the record's
// file name (ADR-0999). Asked again with the same title, it gives the same number.
import { resolve } from "node:path";

import { takeNumber } from "./lib/decision-number-claims.mjs";
import { decisionNumberGit } from "./lib/decision-number-git.mjs";
import { fetchFailedText, titleMissingText } from "./lib/decision-number-text.mjs";
import { MAIN_REMOTE, gitPort, refreshDefaultBranch } from "./lib/pre-push-git.mjs";

const title = process.argv.slice(2).join(" ").trim();
if (title === "") {
  process.stderr.write(titleMissingText);
  process.exitCode = 1;
} else {
  // Git lists paths from the directory it runs in, and an agent may be in any.
  const root = (await gitPort(resolve(".")).run(["rev-parse", "--show-toplevel"])).trimEnd();
  const { remote, tracking, branch, fetched } = await refreshDefaultBranch(
    gitPort(root),
    MAIN_REMOTE,
  );
  if (!fetched) process.stderr.write(fetchFailedText(remote, branch));
  const git = decisionNumberGit(root);
  const { number, slug } = await takeNumber({ git, remote, defaultBranch: tracking, title });
  process.stdout.write(`${number}-${slug}.md\n`);
}
