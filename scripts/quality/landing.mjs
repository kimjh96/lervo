// Lands an approved pull request head together with the others that wait (ADR-1047):
//
//   node scripts/quality/landing.mjs land --pull-request <n> --head <sha> --review <pli_...>
//   node scripts/quality/landing.mjs withdraw --head <sha>
//
// `land` asks for the head, then moves the queue on until that head is on `main`. It acts with the
// login of `gh`, because GitHub starts no workflow for a merge made with an Actions token. Run it as
// a Lervo wait: `lervo work wait <item> --run -- node scripts/quality/landing.mjs land ...`.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { githubApi, retryTransient } from "./lib/ci-github-rest.mjs";
import { isRevision } from "./lib/ci-main-moved.mjs";
import { landingGitHub } from "./lib/landing-github.mjs";
import { requestAndDrive, withdraw } from "./lib/landing-request.mjs";
import { gitPort, readMainRed } from "./lib/main-red-marker.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const gh = (...args) => execFileSync("gh", args, { cwd: repositoryRoot, encoding: "utf8" }).trim();
const log = (line) => process.stdout.write(`${new Date().toISOString()} ${line}\n`);

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    "pull-request": { type: "string" },
    head: { type: "string" },
    review: { type: "string" },
  },
});
const [mode] = positionals;
if (!["land", "withdraw"].includes(mode) || !isRevision(values.head)) {
  process.stderr.write(
    "landing_arguments: use `land --pull-request <n> --head <full sha> --review <pli_...>` or `withdraw --head <full sha>`.\n",
  );
  process.exit(2);
}

const repository = gh("repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner");
const github = landingGitHub({
  api: retryTransient(githubApi({ token: gh("auth", "token") })),
  repository,
});
const outcome =
  mode === "withdraw"
    ? await withdraw({ github, head: values.head })
    : await requestAndDrive({
        github,
        number: Number(values["pull-request"]),
        head: values.head,
        review: values.review,
        template: readFileSync(resolve(repositoryRoot, ".github/PULL_REQUEST_TEMPLATE.md"), "utf8"),
        // An unreadable marker counts as red: the queue waits instead of blaming a head.
        mainIsRed: () => readMainRed(gitPort(repositoryRoot)).status !== "none",
        log,
      });
log(`${outcome.code}: ${outcome.text}`);
process.exitCode = outcome.exitCode;
