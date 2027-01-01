// Moves the landing queue on, as a job of `.github/workflows/landing.yml` on `main` (ADR-1193):
//
//   node scripts/quality/landing-step.mjs
//
// It acts with the job's token and installs nothing. `CHECK_RUN_ID` names the check whose last job
// started it.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { githubApi, readCoreBudget, retryTransient } from "./lib/ci-github-rest.mjs";
import { WORKFLOW_FOLDER } from "./lib/ci-main-moved-head-runs.mjs";
import { spendableGitHubApi } from "./lib/github-api-budget.mjs";
import { landingGitHub } from "./lib/landing-github.mjs";
import { PULL_REQUEST_TEMPLATE } from "./lib/landing-pull-request.mjs";
import { runLandingStep } from "./lib/landing-step-run.mjs";
import { gitPort, readMainRed } from "./lib/main-red-marker.mjs";
import { proofStopFor } from "./lib/proof-stop.mjs";

const { CHECK_RUN_ID, GITHUB_REPOSITORY: repository, GITHUB_RUN_ID } = process.env;
const checkout = resolve(import.meta.dirname, "../..");
const log = (line) => process.stdout.write(`${new Date().toISOString()} ${line}\n`);
const read = (path) => readFileSync(resolve(checkout, path), "utf8");

try {
  const budget = await readCoreBudget(githubApi());
  const api = retryTransient(githubApi({ limit: spendableGitHubApi(budget) }));
  const { created_at: asked } = await api(`repos/${repository}/actions/runs/${GITHUB_RUN_ID}`);
  log(
    `landing_started ${Math.round((Date.now() - Date.parse(asked)) / 1_000)}s after it was asked for`,
  );
  const git = gitPort(checkout);
  await runLandingStep({
    api,
    repository,
    git,
    github: landingGitHub({ api, repository, git }),
    runId: CHECK_RUN_ID,
    workflowText: (name) => read(`${WORKFLOW_FOLDER}/${name}`),
    template: read(PULL_REQUEST_TEMPLATE),
    readMainRed: () => readMainRed(git),
    readProofStop: (main) => proofStopFor(git, main),
    log,
  });
} catch (error) {
  process.stdout.write(`::error title=Landing step failed::${error.message}\n`);
  process.exitCode = 1;
}
