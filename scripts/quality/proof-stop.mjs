#!/usr/bin/env node
// Shows or ends the stop of every proof (ADR-1215).
//
//   proof-stop.mjs                       what stands now
//   proof-stop.mjs --repaired <commit>   ends it for trees that hold this commit of main
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { gitPort } from "./lib/main-red-marker.mjs";
import { endProofStop, readProofStop } from "./lib/proof-stop.mjs";

const MAIN_REF = "refs/remotes/origin/main";
const { values } = parseArgs({ options: { repaired: { type: "string" } } });
const git = gitPort(resolve(import.meta.dirname, "../.."));

try {
  if (values.repaired !== undefined) {
    if (git(["fetch", "--quiet", "origin", `+refs/heads/main:${MAIN_REF}`]).status !== 0)
      throw new Error("proof_stop_main_unread: GitHub did not give main. Try again.");
    const named = git(["rev-parse", "--verify", "--quiet", `${values.repaired}^{commit}`]);
    endProofStop(git, { commit: named.stdout.trim() || values.repaired, mainRef: MAIN_REF });
  }
  const { status, marker } = readProofStop(git);
  process.stdout.write(`${JSON.stringify({ status, stop: marker ?? null }, null, 2)}\n`);
  if (status === "unreadable") process.exitCode = 1;
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
