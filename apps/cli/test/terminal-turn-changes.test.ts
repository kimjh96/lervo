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
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function checkout() {
  const root = await mkdtemp(join(tmpdir(), "lervo-turn-changes-"));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@e.invalid", ...args]);
  git("init", "-q", "-b", "main");
  await writeFile(join(root, "a.ts"), "export const a = 0;\n");
  git("add", ".");
  git("commit", "-q", "-m", "base");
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
  const both = [await checkout(), await checkout()];
  await rm(join(both[broken]!.root, ".git"), { recursive: true });
  const changes = await stoppedTurnChanges(
    {
      endedIn: both[1]!.root,
      found: both.map((each, position) => ({ ...each, left: position === 0 })),
      deadlineAt: performance.now() + 20_000,
    },
    {} as TerminalLifecycleInspection,
    new Date(),
  );
  expect(changes).toEqual({
    told: [{ checkout: both[1 - broken]!.root, paths: ["a.ts"] }],
    untold: [{ checkout: both[broken]!.root, reason: "turn_change_unavailable" }],
  });
});
