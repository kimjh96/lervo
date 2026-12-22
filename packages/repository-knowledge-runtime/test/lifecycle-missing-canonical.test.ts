import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, expect, it, vi } from "vitest";

import { discoverConvergenceBaseline } from "../src/baseline.js";
import { verifyConvergenceLifecycle } from "../src/lifecycle-final.js";
import { fixture } from "./fixture.js";
import { obligationInput, seamContext, workforceSeam } from "./stage-seam-fixture.js";

vi.mock(
  "../src/workforce.js",
  async () => (await import("./stage-seam-fixture.js")).workforceSeam.module,
);

const execute = promisify(execFile);
const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  workforceSeam.reset();
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

// ADR-0872: a repository without AGENTS.md gets it from migration before any bridge is planned.
it("lets lifecycle migration create a missing AGENTS.md instead of refusing the bridge", async () => {
  const f = await fixture(true);
  fixtures.push(f);
  workforceSeam.delegation = f.delegation;
  await rm(resolve(f.root, "AGENTS.md"));
  await execute("git", [
    "-C",
    f.root,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@lervo.invalid",
    "commit",
    "-am",
    "remove the canonical entrypoint",
  ]);

  const baseline = await discoverConvergenceBaseline(f.root, f.events, f.artifacts);
  const state = obligationInput("kconv_missing_canonical", baseline);
  const result = await verifyConvergenceLifecycle(seamContext(f.storage), state, () => undefined);

  expect(result).toMatchObject({ failureCode: null, nextStage: "lifecycle_verification" });
  expect(await readFile(resolve(f.root, "AGENTS.md"), "utf8")).toContain(
    "<!-- lervo:generated repository-agent-entrypoint-v1 -->",
  );
});
