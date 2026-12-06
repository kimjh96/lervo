import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

import { holdRequiredCheck, settleRequiredCheck } from "./lib/ci-base-change-check.mjs";

// `hold` opens the required check before the base-change verification; `settle` completes it
// with that verification's verdict (pli_574b7c27).
const gh = (args, input) => execFileSync("gh", args, { encoding: "utf8", input });
const environment = process.env;
const shared = {
  gh,
  repository: environment.GITHUB_REPOSITORY,
  headSha: environment.HEAD_SHA,
  runUrl: `${environment.GITHUB_SERVER_URL}/${environment.GITHUB_REPOSITORY}/actions/runs/${environment.GITHUB_RUN_ID}`,
};
if (!/^[a-f0-9]{40}$/u.test(shared.headSha ?? "")) throw new Error("ci_base_change_head_invalid");

const command = process.argv[2];
if (command === "hold") {
  const id = holdRequiredCheck(shared);
  appendFileSync(environment.GITHUB_OUTPUT, `check-run=${id}\n`);
} else if (command === "settle") {
  const conclusion = settleRequiredCheck({
    ...shared,
    runId: environment.GITHUB_RUN_ID,
    checkRunId: environment.CHECK_RUN ?? "",
    verification: environment.VERIFICATION ?? "",
    verifyResult: environment.VERIFY_RESULT ?? "",
  });
  process.stdout.write(`${conclusion}\n`);
} else {
  throw new Error("ci_base_change_command_unknown");
}
