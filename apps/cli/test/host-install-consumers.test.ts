import { mkdir, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { readHostLinks, recordActivation } from "../src/host-cli-activation.js";
import { runFollowCycle } from "../src/host-follow-cycle.js";
import { followPassRetention } from "../src/host-follow-retention.js";
import { readFollowState, writeFollowState } from "../src/host-follow-state.js";
import type { InstallConsumers } from "../src/host-install-consumers.js";
import { parseProcessTable } from "../src/host-process-observation.js";
import { retainHostInstalls } from "../src/host-release-retention.js";
import { retentionAttention } from "../src/host-retention-report.js";
import {
  applyReleaseUpgrade,
  retainHostReleases,
  type HostUpgradeDependencies,
} from "../src/host-upgrade.js";
import { rollbackActivation } from "../src/host-upgrade-rollback.js";
import { cleanDirectories, followHarness, release } from "./host-follow-fixture.js";

afterEach(cleanDirectories);

const install = (version: string) => `${version}-${"c".repeat(12)}`;
const noConsumers = async (): Promise<InstallConsumers> => ({ processes: [], serviceInstalls: [] });

async function threeReleases(nowFor: (tag: string) => Date = () => new Date()) {
  const harness = await followHarness();
  harness.releases.push(release("9.9.10"), release("9.9.11"));
  const upgrade = async (tag: string, deps: Partial<HostUpgradeDependencies> = {}) => {
    const result = await applyReleaseUpgrade(harness.source, tag, {
      ...harness.upgrade,
      now: () => nowFor(tag),
      ...deps,
    });
    if (result.status !== "activated") throw new Error(`expected ${tag} to activate`);
    return result;
  };
  return { harness, upgrade };
}

describe("ADR-0665 install consumers", () => {
  it("keeps an old install that a live process started through the link still runs", async () => {
    const started = Date.now() - 60 * 60 * 1000;
    // v9.9.9 activated in the fixture on 2026-11-17; the process started after it, before 9.9.10.
    const { harness, upgrade } = await threeReleases();
    await upgrade("v9.9.10");
    const serve = {
      pid: 4242,
      startedAt: started,
      command: `node ${resolve(harness.layout.binDirectory, "lervo")} application serve`,
      files: [],
    };
    const third = await upgrade("v9.9.11", {
      inspectInstallConsumers: async () => ({ processes: [serve], serviceInstalls: [] }),
    });
    expect(third.retention.installs).toMatchObject({
      status: "ran",
      removed: [resolve(harness.layout.downloadsDirectory, `v${install("9.9.10")}`)],
      remaining: 3,
      bound: 2,
      keptForConsumers: 1,
    });
    expect(await readdir(harness.layout.installsDirectory)).toContain(install("9.9.9"));
    // Once the process is gone, the next run removes it.
    const after = await retainHostReleases(harness.upgrade, async () => []);
    expect(after.installs).toMatchObject({
      status: "ran",
      removed: [resolve(harness.layout.installsDirectory, install("9.9.9"))],
    });
  });

  it("keeps an install a process names or has mapped, and keeps everything when it cannot tell", async () => {
    const { harness, upgrade } = await threeReleases();
    await upgrade("v9.9.10");
    const mapped = `7f00-7f10 r-xp 0 08:01 12 ${resolve(harness.layout.installsDirectory, install("9.9.9"), "node_modules/x/binding.node")}\n`;
    const unknown = await upgrade("v9.9.11", {
      inspectInstallConsumers: async () => {
        throw new Error("ps failed");
      },
    });
    expect(unknown.retention.installs).toEqual({
      status: "skipped",
      reason: "references_unavailable",
      removed: [],
    });
    expect(await readdir(harness.layout.installsDirectory)).toHaveLength(3);
    const kept = await retainHostInstalls(harness.layout, [], async () => ({
      processes: [{ pid: 7, startedAt: null, command: "claude", files: [mapped] }],
      serviceInstalls: [],
    }));
    expect(kept).toMatchObject({ status: "ran", keptForConsumers: 1, remaining: 3 });
  });

  it("parses the ps start time of single-digit days", () => {
    expect(
      parseProcessTable(
        "  42 Sun Nov  1 04:07:00 2026 node /x/lervo serve\n7 Sat Nov 28 23:42:45 2026 sh\n",
      ),
    ).toEqual([
      {
        pid: 42,
        startedAt: new Date(2026, 10, 1, 4, 7, 0).getTime(),
        command: "node /x/lervo serve",
        files: [],
      },
      { pid: 7, startedAt: new Date(2026, 10, 28, 23, 42, 45).getTime(), command: "sh", files: [] },
    ]);
  });
});

describe("ADR-0665 rollback window", () => {
  it("keeps both sides of a crash-left pending record so its rollback still works", async () => {
    const { harness, upgrade } = await threeReleases();
    await upgrade("v9.9.10");
    const before = await readHostLinks(harness.layout);
    // A crash between the renames of a 9.9.10 -> 9.9.11 activation, after 9.9.11 was installed.
    const next = resolve(harness.layout.installsDirectory, install("9.9.11"), "dist");
    await mkdir(next, { recursive: true });
    for (const file of ["bin.js", "node-runtime.js"]) await writeFile(resolve(next, file), "");
    const crashed = `hact_${"e".repeat(24)}`;
    await recordActivation(harness.layout, {
      activationId: crashed,
      kind: "release",
      outcome: "pending",
      activatedAt: new Date().toISOString(),
      links: [...before].map(([name, previous]) => ({
        name,
        path: resolve(harness.layout.binDirectory, name),
        previous,
        current: resolve(next, name === "lervo" ? "bin.js" : "node-runtime.js"),
      })),
    });
    const kept = await retainHostInstalls(harness.layout, [], noConsumers);
    expect(kept).toMatchObject({
      status: "ran",
      removed: [resolve(harness.layout.installsDirectory, install("9.9.9"))],
      remaining: 2,
    });
    expect((await readdir(harness.layout.installsDirectory)).sort()).toEqual([
      install("9.9.10"),
      install("9.9.11"),
    ]);
    await expect(rollbackActivation(crashed, true, harness.upgrade)).resolves.toMatchObject({
      reconciledActivations: [crashed],
    });
    expect(await readHostLinks(harness.layout)).toEqual(before);
  });

  it("rolls back C to B after a quick A, B, C and keeps both for undoing that rollback", async () => {
    const { harness, upgrade } = await threeReleases();
    await upgrade("v9.9.10");
    const third = await upgrade("v9.9.11");
    const back = await rollbackActivation(third.activation.activationId, true, harness.upgrade);
    expect((await readHostLinks(harness.layout)).get("lervo")).toContain(install("9.9.10"));
    const report = await retainHostReleases(harness.upgrade, async () => []);
    // Both installs stay; only the download of the release the links no longer run goes.
    expect(report.installs).toMatchObject({
      status: "ran",
      removed: [resolve(harness.layout.downloadsDirectory, `v${install("9.9.11")}`)],
      remaining: 2,
    });
    await expect(
      rollbackActivation(back.activation?.activationId ?? "", true, harness.upgrade),
    ).resolves.toMatchObject({ status: "rolled_back", activation: { outcome: "active" } });
    expect((await readHostLinks(harness.layout)).get("lervo")).toContain(install("9.9.11"));
  });
});

describe("ADR-0665 retention reporting", () => {
  it("reports a busy host lock on a follower pass and names attention after three passes", async () => {
    const harness = await followHarness();
    await writeFile(harness.layout.lockPath, `${process.pid}\n`);
    const cycle = await runFollowCycle(harness.dependencies);
    expect(cycle).toMatchObject({ outcome: "repositories_upgraded" });
    const recorded = (await readFollowState(harness.layout)).lastPass?.retention;
    expect(recorded).toMatchObject({
      installs: { status: "skipped", reason: "lock_busy", removed: [] },
      runtimes: { status: "ran", removed: 0 },
      overBoundPasses: 1,
    });
    expect(retentionAttention(recorded)).toBeNull();
    const state = await readFollowState(harness.layout);
    if (state.lastPass?.retention === undefined) throw new Error("expected a retention report");
    state.lastPass.retention.overBoundPasses = 2;
    await writeFollowState(harness.layout, state);
    const third = await followPassRetention(harness.dependencies);
    expect(third.overBoundPasses).toBe(3);
    expect(retentionAttention(third)).toMatch(/^host_retention_over_bound: /u);
  });
});
