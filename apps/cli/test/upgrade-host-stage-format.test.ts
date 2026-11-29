import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runCli as runUnisolatedCli } from "../src/main.js";
import { formatUpgradeReceipt } from "../src/upgrade-format.js";
import { hostScopedUpgradeStages, isHostScopedUpgradeStage } from "../src/upgrade-stage-policy.js";
import { withIsolatedUpgradeHost } from "./upgrade-host-isolation.js";

const runCli = withIsolatedUpgradeHost(runUnisolatedCli);
const roots: string[] = [];
const previous = process.env.LERVO_USER_STATE_DIRECTORY;
afterEach(async () => {
  if (previous === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = previous;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function temporary(prefix: string): Promise<string> {
  const path = await mkdtemp(resolve(tmpdir(), prefix));
  roots.push(path);
  return path;
}

function io(root: string, stdout: string[]) {
  return { cwd: root, stdout: (text: string) => stdout.push(text), stderr: () => undefined };
}

describe("host stages in repository upgrade output (ADR-0672)", () => {
  it("names exactly the stages that change the host, not the repository", () => {
    expect([...hostScopedUpgradeStages].sort()).toEqual([
      "host_service",
      "replica_service",
      "runtime_retention",
    ]);
    for (const stage of ["repository_node", "event_writer", "knowledge_materialization"])
      expect(isHostScopedUpgradeStage(stage)).toBe(false);
  });

  it("marks applied host stages so they do not read as a held repository's changes", () => {
    const text = formatUpgradeReceipt({
      schemaVersion: 1,
      operation: "repository_upgrade",
      planId: "upg_000000000000000000000000",
      status: "lervo_debt",
      appliedStages: ["host_service", "replica_service", "runtime_retention"],
      hostStages: ["host_service", "replica_service", "runtime_retention"],
      skippedStages: [],
      notices: [],
      knowledgeLint: null,
      nextPlanId: "upg_000000000000000000000001",
      pending: [],
      cliAcquisition: "outside_repository_upgrade",
    });
    expect(text).toContain(
      "applied: host_service (host stage), replica_service (host stage), runtime_retention (host stage)",
    );
  });

  it("labels host stages on a held repository's plan and lists the ones its apply ran", async () => {
    process.env.LERVO_USER_STATE_DIRECTORY = await temporary("lervo-host-stage-state-");
    const root = await temporary("lervo-host-stage-repository-");
    await writeFile(resolve(root, "main.ts"), "export const value = true;\n");
    expect(await runCli(["init", "--minimal", "--name", "held-fixture"], io(root, []))).toBe(0);
    expect(await runCli(["repository", "hold", "--root", root], io(root, []))).toBe(0);

    const planned: string[] = [];
    await runCli(["upgrade"], io(root, planned));
    const text = planned.join("");
    expect(text).toContain("so the hold does not stop them");
    for (const label of [
      "runtime retention",
      "host resident service",
      "repository replica service",
    ])
      expect(text).toContain(`host stage · ${label}:`);

    const applied: string[] = [];
    await runCli(["upgrade", "--apply", "--json"], io(root, applied));
    const receipt = JSON.parse(applied.join("")) as {
      appliedStages: string[];
      hostStages: string[];
    };
    expect(receipt.hostStages).toEqual(receipt.appliedStages.filter(isHostScopedUpgradeStage));
    // Every other applied stage would be a hold violation; a held repository applies none.
    for (const stage of [
      "capabilities",
      "terminal_integration",
      "knowledge_materialization",
      "repository_node",
      "event_writer",
    ])
      expect(receipt.appliedStages).not.toContain(stage);
  }, 120_000);
});
