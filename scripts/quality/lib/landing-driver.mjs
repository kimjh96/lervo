// What a landing command does, as `main` has it (ADR-1080). `landing-code.mjs` loads this module from
// `main`, so a checkout of any age reads the arguments, asks, and takes each step by the same code.
//
// The loop of an older checkout calls it (`landing-loop.mjs`). Keep `landingDriver`, `start`, `turn`,
// and what they answer, and read a `state` an earlier version of this module gave.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { githubApi, retryTransient } from "./ci-github-rest.mjs";
import { isRevision } from "./ci-main-moved.mjs";
import { APPROVAL_TIMEOUT_MS, approvalReader } from "./landing-approval.mjs";
import { landingGitHub } from "./landing-github.mjs";
import { landingOutcome } from "./landing-notices.mjs";
import { PULL_REQUEST_TEMPLATE } from "./landing-pull-request.mjs";
import { rejoin } from "./landing-rejoin.mjs";
import { landingTurns, withdraw } from "./landing-request.mjs";
import { gitPort, readMainRed } from "./main-red-marker.mjs";

const TEMPLATE = resolve(import.meta.dirname, "../../..", PULL_REQUEST_TEMPLATE);
const OPTIONS = Object.fromEntries(
  ["pull-request", "head", "review", "urgent", "landing", "cause"].map((name) => [
    name,
    { type: "string" },
  ]),
);

/** The command `args` give, or null when they give none. */
export function landingCommand(args) {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: OPTIONS });
  } catch {
    return null;
  }
  const { positionals, values } = parsed;
  const [mode] = positionals;
  if (positionals.length !== 1) return null;
  const { head, review, urgent, cause } = values;
  if (mode === "rejoin") return { mode, landing: Number(values.landing), cause };
  if (!["land", "withdraw"].includes(mode) || !isRevision(head)) return null;
  return { mode, number: Number(values["pull-request"]), head, review, urgent };
}

/**
 * The landing of the repository that `checkout` belongs to, with the login of `gh`. `start` and
 * `turn` answer an `outcome`, which ends the command, or the `state` of the next `turn` and how long
 * to pause before it.
 */
export function landingDriver({ checkout, log }) {
  const git = gitPort(checkout);
  const run = (program, args, options) =>
    execFileSync(program, args, { cwd: checkout, encoding: "utf8", ...options });
  const gh = (...args) => run("gh", args).trim();
  const repository = gh("repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner");
  const github = landingGitHub({
    api: retryTransient(githubApi({ token: gh("auth", "token") })),
    repository,
    git,
  });
  const turns = landingTurns({
    github,
    readApproval: approvalReader((args) => run("lervo", args, { timeout: APPROVAL_TIMEOUT_MS })),
    template: readFileSync(TEMPLATE, "utf8"),
    readMainRed: () => readMainRed(git),
    log,
  });
  return {
    async start(args) {
      const command = landingCommand(args);
      if (command === null) return { outcome: landingOutcome("badArguments") };
      const { mode, ...values } = command;
      if (mode === "land") return turns.ask(values);
      const once = mode === "withdraw" ? withdraw : rejoin;
      return { outcome: await once({ github, ...values }) };
    },
    turn: turns.turn,
  };
}
