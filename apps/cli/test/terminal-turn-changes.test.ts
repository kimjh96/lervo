// Each checkout of a moved turn answers on its own: one that fails takes nothing from the other.
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { captureRepositorySnapshot } from "@lervo/orchestrator";
import { afterEach, expect, it } from "vitest";

import type { TerminalLifecycleInspection } from "../src/terminal-hook-contract.js";
import { stoppedTurnChanges } from "../src/terminal-turn-changes.js";

const roots: string[] = [];
const BEFORE_THE_TURN = {
  ...process.env,
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@e.invalid",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@e.invalid",
  GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
};
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function checkout() {
  const root = await mkdtemp(join(tmpdir(), "lervo-turn-changes-"));
  roots.push(root);
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args]);
  git("init", "-q", "-b", "main");
  await writeFile(join(root, "a.ts"), "export const a = 0;\n");
  git("add", ".");
  // The commit is older than the turn, so its reflog tells how the turn found the checkout.
  execFileSync("git", ["-C", root, "commit", "-q", "-m", "base"], { env: BEFORE_THE_TURN });
  const prepared = {
    schemaVersion: 1 as const,
    observationId: "tobs_movedTurn01",
    ...(await captureRepositorySnapshot(root)),
  };
  await writeFile(join(root, "a.ts"), "export const a = 1;\n");
  return { root, prepared };
}

it.each([
  ["the checkout the turn began in", 0],
  ["the checkout it moved to", 1],
])("keeps the other checkout's paths when Git fails in %s", async (_name, broken) => {
  const turnStartedAt = new Date(Date.now() - 1_000);
  const both = [await checkout(), await checkout()] as const;
  await rm(join(both[broken]!.root, ".git"), { recursive: true });
  const changes = await stoppedTurnChanges(
    {
      endedIn: both[1].root,
      found: [
        { role: "began", ...both[0] },
        { role: "ended", root: both[1].root, prepared: null },
      ],
      deadlineAt: performance.now() + 20_000,
    },
    {} as TerminalLifecycleInspection,
    turnStartedAt,
  );
  expect(changes).toEqual({
    told: [{ checkout: both[1 - broken]!.root, paths: ["a.ts"] }],
    untold: [{ checkout: both[broken]!.root, reason: "turn_change_unavailable" }],
  });
});
