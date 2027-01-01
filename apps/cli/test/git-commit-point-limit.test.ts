// The words a tool hook adds before a `git commit`: each step asks Git which commit point runs in
// the checkout, and a Git that does not answer may not hold the hook past that step's own limit.
import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";

import { decisionContextBeforeAction } from "../src/decision-comparison-checkout.js";
import { freshnessContextBeforeCommit } from "../src/knowledge-freshness-gate.js";
import { limitedTo } from "./hook-delivery-fixture.js";

const LIMIT_MS = 200;
const calls = [{ kind: "action" as const, action: "commit" as const }];

/** A repository whose Git does not say which hooks folder it uses until the test is over. */
async function checkoutWithHeldGit(): Promise<string> {
  const directory = await mkdtemp(resolve(tmpdir(), "lervo-held-git-"));
  const released = resolve(directory, "released");
  const checkout = resolve(directory, "checkout");
  execFileSync("git", ["init", "-q", checkout]);
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const held = `while [ ! -e '${released}' ] && [ -d '${directory}' ]; do sleep 0.1; done`;
  const script = `#!/bin/sh\ncase "$*" in *core.hooksPath*) ${held};; esac\nexec '${real}' "$@"\n`;
  await writeFile(resolve(directory, "git"), script);
  await chmod(resolve(directory, "git"), 0o755);
  vi.stubEnv("PATH", `${directory}:${process.env.PATH}`);
  onTestFinished(async () => {
    await writeFile(released, "");
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  });
  return checkout;
}

it("says that the commit's documents were not checked when Git does not name its hooks", async () => {
  const workingDirectory = await checkoutWithHeldGit();
  limitedTo({ commitFreshness: LIMIT_MS });
  expect(
    await freshnessContextBeforeCommit({ workingDirectory, calls, now: new Date() }),
  ).toContain("deadline_exceeded");
});

it("says that no comparison was asked for when Git does not name its hooks", async () => {
  const workingDirectory = await checkoutWithHeldGit();
  limitedTo({ decisionRequest: LIMIT_MS });
  expect(await decisionContextBeforeAction({ workingDirectory, calls, now: new Date() })).toContain(
    "decision_comparison_not_requested",
  );
});
