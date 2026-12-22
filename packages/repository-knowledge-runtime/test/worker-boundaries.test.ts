import { rm } from "node:fs/promises";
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
