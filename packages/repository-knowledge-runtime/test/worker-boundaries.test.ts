import { mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { expect, it } from "vitest";

import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture } from "./fixture.js";

it("tells each boundary between a cycle's steps and between its convergence stages", async () => {
  const f = await fixture(true);
  const seen: string[] = [];
  const run = () =>
    runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "boundaries",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      onBoundary: () => void seen.push("boundary"),
      applyOwnerStatedInstructions: async () => void seen.push("owner rules"),
      shouldYield: async () => {
        seen.push("asked to yield");
        return false;
      },
    });
  try {
    await run();
    const rules = seen.indexOf("owner rules");
    expect(rules).toBeGreaterThan(0);
    expect([seen[rules - 1], seen[rules + 1]]).toEqual(["boundary", "boundary"]);
    // A resident asks between stages, so a cycle of several stages moves at each of them.
    const between = seen
      .slice(rules)
      .flatMap((entry, at, rest) => (entry === "asked to yield" ? [rest[at - 1]] : []));
    expect(between.length).toBeGreaterThan(0);
    expect(new Set(between)).toEqual(new Set(["boundary"]));
  } finally {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}, 60_000);

it("says what owner-turn work could not keep when it gives way to another repository", async () => {
  const f = await fixture(true);
  let applied = false;
  try {
    // A directory where the record of failed steps goes, so no step's outcome can be kept.
    const records = resolve(f.root, ".lervo/state/knowledge/owner-turn-steps.json");
    await mkdir(resolve(records, "in-the-way"), { recursive: true });
    const outcome = await runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "gives-way",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      applyOwnerStatedInstructions: async () => void (applied = true),
      mustYield: async () => applied,
      yieldReason: () => "knowledge_cycle_yielded_to_waiting_repository",
    });
    expect(outcome).toMatchObject({
      status: "busy",
      reason: "knowledge_cycle_yielded_to_waiting_repository",
      terminalSkillsUnkept: expect.any(String),
      ownerTurnsUnkept: { apply_rules: expect.stringMatching(/\(step succeeded\)$/u) },
    });
  } finally {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}, 60_000);
