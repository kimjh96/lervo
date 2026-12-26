import { execFileSync } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { processKnowledgeConvergence } from "@lervo/repository-knowledge";
import {
  assertConvergenceSourceCurrent,
  assertConvergenceSourceExact,
} from "../src/convergence-source-fence.js";
import { createConvergenceRuntimeHost } from "../src/host.js";
import type { ConvergenceRuntimeContext } from "../src/stage-context.js";
import { fixture } from "./fixture.js";

const target = "docs/specs/runtime.md";
const requirement = "Background model calls are limited to two per host.";

let f: Awaited<ReturnType<typeof fixture>>;
afterEach(async () => {
  await f.storage.close();
  await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

it("integrates a requirement again after a reset undid its commit (ADR-0967)", async () => {
  f = await fixture(true, true, true);
  await writeFile(
    resolve(f.root, "src/runtime.ts"),
    "export const maximumBackgroundCalls = 2; // observed runtime limit\n",
  );
  const context: ConvergenceRuntimeContext = {
    storage: f.storage,
    provider: "claude",
    executable: f.executable,
    admissionDirectory: f.admissionDirectory,
    signal: new AbortController().signal,
    liveWorkPending: async () => false,
    assertSourceExact: (input) => assertConvergenceSourceExact(context, input),
    assertSourceCurrent: (input) => assertConvergenceSourceCurrent(context, input),
  };
  const cycle = () =>
    processKnowledgeConvergence({
      events: f.events,
      artifacts: f.artifacts,
      host: createConvergenceRuntimeHost(context),
      workerId: "rewound-integration",
      writableEventSchemaVersion: 4,
      maximumStages: 1,
    });
  const integrations = () =>
    f.events
      .list({ limit: 1_000 })
      .filter(
        (event) =>
          event.type === "repository.knowledge.stage.recorded" &&
          event.payload.stage === "canonical_integration" &&
          event.payload.state === "current",
      ).length;
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", f.root, ...args], { encoding: "utf8" }).trim();
  const live = () => readFile(resolve(f.root, target), "utf8");

  const original = await live();
  const head = git("rev-parse", "HEAD");
  const integrated = git("rev-parse", "knowledge-integration");
  for (let turn = 0; turn < 12 && integrations() === 0; turn++) await cycle();
  expect(await live()).toContain(requirement);

  // A publication sync or a supersession puts the branch, the document and the target back.
  git("reset", "-q", "--soft", head);
  await writeFile(resolve(f.root, target), original);
  git("update-ref", "refs/heads/knowledge-integration", integrated);

  const settled = ["idle", "attention_required", "recovery_required"];
  let state = "";
  for (let turn = 0; turn < 30 && !settled.includes(state); turn++) state = (await cycle()).state;
  expect(state).toBe("idle");
  expect(await live()).toContain(requirement);
  expect(integrations()).toBe(2);
  expect(
    f.events
      .list({ limit: 1_000 })
      .filter((event) => event.type === "repository.knowledge.convergence.recorded")
      .at(-1)?.payload.terminalState,
  ).toBe("current");
}, 170_000);
