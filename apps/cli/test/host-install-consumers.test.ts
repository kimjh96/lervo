import { mkdir, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { readHostLinks, recordActivation } from "../src/host-cli-activation.js";
import { runFollowCycle } from "../src/host-follow-cycle.js";
import { followPassRetention } from "../src/host-follow-retention.js";
import { readFollowState, writeFollowState } from "../src/host-follow-state.js";
import type { InspectInstallConsumers, InstallConsumers } from "../src/host-install-consumers.js";
import type { HostProcess } from "../src/host-process-observation.js";
import { parseProcessTable } from "../src/host-process-observation.js";
import { retainHostInstalls, type InstallConsumerProbe } from "../src/host-release-retention.js";
import {
  retentionAttention,
  retentionLines,
  retentionOverBound,
} from "../src/host-retention-report.js";
import {
  applyReleaseUpgrade,
  retainHostReleases,
  type HostUpgradeDependencies,
} from "../src/host-upgrade.js";
import { rollbackActivation } from "../src/host-upgrade-rollback.js";
import { cleanDirectories, followHarness, release } from "./host-follow-fixture.js";

afterEach(cleanDirectories);

const install = (version: string) => `${version}-${"c".repeat(12)}`;
const consumersOf =
  (...processes: HostProcess[]): InspectInstallConsumers =>
  async (): Promise<InstallConsumers> => ({ processes, serviceInstalls: [] });
const probe = (inspect: InspectInstallConsumers): InstallConsumerProbe => ({
  inspect,
  snapshot: async () => "",
  fresh: async () => "",
});
const noConsumers = probe(consumersOf());

async function threeReleases() {
  const harness = await followHarness();
  harness.releases.push(release("9.9.10"), release("9.9.11"));
  const upgrade = async (tag: string, deps: Partial<HostUpgradeDependencies> = {}) => {
    const result = await applyReleaseUpgrade(harness.source, tag, { ...harness.upgrade, ...deps });
    if (result.status !== "activated") throw new Error(`expected ${tag} to activate`);
    return result;
  };
  return { harness, upgrade };
}

describe("ADR-0665 install consumers", () => {
  it("keeps the install a process has mapped, lists it, and raises no alarm", async () => {
    const { harness, upgrade } = await threeReleases();
    await upgrade("v9.9.10");
    const old = resolve(harness.layout.installsDirectory, install("9.9.9"));
    const serve: HostProcess = {
      pid: 4242,
      command: `node ${resolve(harness.layout.binDirectory, "lervo")} application serve --stdio`,
      files: [`7f00-7f10 r-xp 0 08:01 12 ${old}/node_modules/@lervo/cli/dist/native/x.node\n`],
    };
    const third = await upgrade("v9.9.11", { inspectInstallConsumers: consumersOf(serve) });
    expect(third.retention.installs).toMatchObject({
      status: "ran",
      remaining: 3,
      bound: 2,
      unexplained: 0,
      keptForConsumers: [
        {
          installDirectory: old,
          pid: 4242,
          process: "node lervo application serve",
          evidence: "named",
        },
      ],
    });
    expect(retentionOverBound(third.retention)).toBe(false);
    expect(retentionLines(third.retention).join("\n")).toContain(
      `kept ${install("9.9.9")} for pid 4242 (node lervo application serve); restart that process`,
    );
    // Once the process is gone, the next run removes it.
    const after = await retainHostReleases(harness.upgrade, async () => []);
    expect(after.installs).toMatchObject({ status: "ran", removed: [old] });
  });

  it("never narrows by start time: a link process without file evidence keeps every install", async () => {
    const { harness, upgrade } = await threeReleases();
    await upgrade("v9.9.10");
    // On WSL2 ps could claim this Node started after the last switch; nothing here trusts that.
    const node: HostProcess = {
      pid: 77,
      command: `node ${resolve(harness.layout.cliDirectory, "current")}/dist/bin.js node serve`,
      files: [],
    };
    const third = await upgrade("v9.9.11", { inspectInstallConsumers: consumersOf(node) });
    expect(third.retention.installs).toMatchObject({ status: "ran", remaining: 3 });
    expect(
      third.retention.installs.status === "ran" && third.retention.installs.keptForConsumers,
    ).toEqual([
      expect.objectContaining({
        installDirectory: resolve(harness.layout.installsDirectory, install("9.9.9")),
        evidence: "unproven",
      }),
    ]);
    expect(await readdir(harness.layout.installsDirectory)).toHaveLength(3);
  });

  it("keeps everything with a short detail when inspection fails", async () => {
    const { harness, upgrade } = await threeReleases();
    await upgrade("v9.9.10");
    const unknown = await upgrade("v9.9.11", {
      inspectInstallConsumers: async () => {
        throw Object.assign(new Error("ps failed"), { code: "ETIMEDOUT" });
      },
    });
    expect(unknown.retention.installs).toEqual({
      status: "skipped",
      reason: "references_unavailable",
      removed: [],
      detail: "ETIMEDOUT",
    });
    expect(await readdir(harness.layout.installsDirectory)).toHaveLength(3);
  });

  it("re-checks an install right before removing it and keeps one a process took up since", async () => {
    const { harness, upgrade } = await threeReleases();
    await upgrade("v9.9.10");
    await upgrade("v9.9.11", {
      inspectInstallConsumers: consumersOf({
        pid: 9,
        command: "claude",
        files: [`${resolve(harness.layout.installsDirectory, install("9.9.9"))}/x`],
      }),
    });
    const old = resolve(harness.layout.installsDirectory, install("9.9.9"));
    const late: HostProcess = {
      pid: 31,
      command: "claude",
      files: [`${old}/claude-agent-sdk/claude`],
    };
    let calls = 0;
    const inspect: InspectInstallConsumers = async (_layout, readTable) => {
      await readTable();
      return { processes: (calls += 1) === 1 ? [] : [late], serviceInstalls: [] };
    };
    const fresh = vi.fn(async () => "");
    const report = await retainHostInstalls(harness.layout, [], { ...probe(inspect), fresh });
    expect(report).toMatchObject({
      status: "ran",
      removed: [],
      keptForConsumers: [{ installDirectory: old, pid: 31, evidence: "named" }],
    });
    expect(calls).toBe(2);
    // The re-check reads a fresh table, never the shared snapshot.
    expect(fresh).toHaveBeenCalledTimes(1);
    expect(await readdir(harness.layout.installsDirectory)).toContain(install("9.9.9"));
  });

  it("reads no process table when nothing beyond the window is installed", async () => {
    const { harness, upgrade } = await threeReleases();
    const readProcessTable = vi.fn(async () => "");
    const inspectInstallConsumers = vi.fn(consumersOf());
    const deps = { readProcessTable, inspectInstallConsumers };
    const second = await upgrade("v9.9.10", deps);
    await retainHostReleases({ ...harness.upgrade, ...deps }, async () => []);
    expect(second.retention.installs).toMatchObject({ status: "ran", remaining: 2 });
    expect(inspectInstallConsumers).not.toHaveBeenCalled();
    expect(readProcessTable).not.toHaveBeenCalled();
  });

  it("parses the process table", () => {
    expect(parseProcessTable("  42 node /x/lervo serve\n7 sh\n\n")).toEqual([
      { pid: 42, command: "node /x/lervo serve", files: [] },
      { pid: 7, command: "sh", files: [] },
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

  it("says when unreadable follower state reset the pass count, and keeps a failure's detail", async () => {
    const harness = await followHarness();
    await writeFile(harness.layout.follow.statePath, "{");
    harness.upgrade.retainNodeRuntimes = async () => {
      throw Object.assign(new Error("disk"), { code: "EIO" });
    };
    const report = await followPassRetention(harness.dependencies);
    expect(report).toMatchObject({
      countReset: "follow_state_invalid",
      overBoundPasses: 1,
      runtimes: { status: "skipped", reason: "retention_failed", detail: "EIO" },
    });
  });
});
