import { lstat, mkdir, readdir, utimes, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { readActivationJournal, readHostLinks } from "../src/host-cli-activation.js";
import { runFollowCycle } from "../src/host-follow-cycle.js";
import { applyReleaseUpgrade, type HostUpgradeDependencies } from "../src/host-upgrade.js";
import { rollbackActivation } from "../src/host-upgrade-rollback.js";
import { nodeRuntimesDirectory, pointCurrentNodeRuntime } from "../src/node-runtime-pointer.js";
import { retainNodeRuntimes } from "../src/node-runtime-retention.js";
import { cleanDirectories, followHarness, release } from "./host-follow-fixture.js";

afterEach(cleanDirectories);

const runtimeName = (index: number) => index.toString(16).padStart(16, "0");
const runtimesIn = async (root: string) =>
  (await readdir(root)).filter((name) => /^[a-f0-9]{16}$/u.test(name)).sort();
const exists = async (path: string) => (await lstat(path).catch(() => null)) !== null;

/** Managed Node runtimes 1..total, oldest first, with `current` naming the newest. */
async function writeRuntimes(home: string, total: number): Promise<string> {
  const root = nodeRuntimesDirectory(home, "linux");
  for (let index = 1; index <= total; index += 1) {
    const directory = resolve(root, runtimeName(index));
    await mkdir(directory, { recursive: true });
    const payload = resolve(directory, "node-runtime.js");
    await writeFile(payload, "export {};\n");
    await writeFile(
      resolve(directory, `lervo-node-launcher-${runtimeName(index).slice(0, 12)}`),
      `#!/bin/sh\nexec '/node' '${payload}' "$@"\n`,
    );
    await utimes(directory, new Date(index * 1000), new Date(index * 1000));
  }
  await pointCurrentNodeRuntime({
    runtimeDirectory: runtimeName(total),
    homeDirectory: home,
    platform: "linux",
  });
  return root;
}

async function upgradeHarness() {
  const harness = await followHarness();
  harness.releases.push(release("9.9.10"), release("9.9.11"));
  const upgrade = (tag: string, deps: HostUpgradeDependencies = harness.upgrade) =>
    applyReleaseUpgrade(harness.source, tag, deps).then((result) => {
      if (result.status !== "activated") throw new Error(`expected ${tag} to activate`);
      return result;
    });
  return { harness, upgrade };
}

describe("ADR-0665 host install retention", () => {
  it("keeps only the active install and the one before it, and only the current download", async () => {
    const { harness, upgrade } = await upgradeHarness();
    const { layout } = harness;
    const relative = (paths: string[]) =>
      paths.map((path) => path.slice(layout.cliDirectory.length + 1)).sort();
    // Rollback only moves links, so the previous release's download goes at once.
    expect(relative((await upgrade("v9.9.10")).pruned)).toEqual([
      `downloads/v9.9.9-${"c".repeat(12)}`,
    ]);
    const third = await upgrade("v9.9.11");
    expect(relative(third.pruned)).toEqual([
      `downloads/v9.9.10-${"c".repeat(12)}`,
      `installs/9.9.9-${"c".repeat(12)}`,
    ]);
    expect((await readdir(layout.installsDirectory)).sort()).toEqual([
      `9.9.10-${"c".repeat(12)}`,
      `9.9.11-${"c".repeat(12)}`,
    ]);
    expect(await readdir(layout.downloadsDirectory)).toEqual([`v9.9.11-${"c".repeat(12)}`]);
    // The journal stays as history; only its newest records keep their installs.
    expect(await readActivationJournal(layout)).toHaveLength(3);
    // Rollback by id still works for the most recent activation.
    await expect(
      rollbackActivation(third.activation.activationId, true, harness.upgrade),
    ).resolves.toMatchObject({ status: "rolled_back", activation: { outcome: "active" } });
    expect((await readHostLinks(layout)).get("lervo")).toContain(`9.9.10-${"c".repeat(12)}`);
  });

  it("refuses a rollback to a pruned install before anything moves", async () => {
    const { harness, upgrade } = await upgradeHarness();
    const { layout } = harness;
    const second = await upgrade("v9.9.10");
    const third = await upgrade("v9.9.11");
    await rollbackActivation(third.activation.activationId, true, harness.upgrade);
    const links = await readHostLinks(layout);
    const journal = await readActivationJournal(layout);
    const pruned = {
      code: "host_upgrade_activation_pruned",
      details: {
        activationId: second.activation.activationId,
        installDirectory: resolve(layout.installsDirectory, `9.9.9-${"c".repeat(12)}`),
      },
    };
    for (const apply of [false, true])
      await expect(
        rollbackActivation(second.activation.activationId, apply, harness.upgrade),
      ).rejects.toMatchObject(pruned);
    expect(await readHostLinks(layout)).toEqual(links);
    expect(await readActivationJournal(layout)).toEqual(journal);
  });
});

describe("ADR-0665 Node runtime retention", () => {
  it("retires unused runtimes and stale installs on a follower pass", async () => {
    const harness = await followHarness();
    const root = await writeRuntimes(harness.home, 4);
    const stale = resolve(harness.layout.installsDirectory, `1.0.0-${"0".repeat(12)}`);
    await mkdir(stale, { recursive: true });
    harness.upgrade.retainNodeRuntimes = () =>
      retainNodeRuntimes({
        homeDirectory: harness.home,
        platform: "linux",
        processCommands: async () => "",
      });
    await expect(runFollowCycle(harness.dependencies)).resolves.toMatchObject({
      outcome: "repositories_upgraded",
    });
    expect(await runtimesIn(root)).toEqual([runtimeName(3), runtimeName(4)]);
    expect(await exists(stale)).toBe(false);
  });

  it("keeps a runtime a live process runs when a host upgrade retires the others", async () => {
    const { harness, upgrade } = await upgradeHarness();
    const root = await writeRuntimes(harness.home, 4);
    const live = `42 /node ${resolve(root, runtimeName(1), "node-runtime.js")} run\n`;
    await upgrade("v9.9.10", {
      ...harness.upgrade,
      retainNodeRuntimes: () =>
        retainNodeRuntimes({
          homeDirectory: harness.home,
          platform: "linux",
          processCommands: async () => live,
        }),
    });
    expect(await runtimesIn(root)).toEqual([runtimeName(1), runtimeName(3), runtimeName(4)]);
  });
});
