import { execFile } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import type { ProjectStorage } from "@lervo/project-storage";
import { afterEach, describe, expect, it } from "vitest";

import { ConvergenceOwnership } from "../src/convergence-owner.js";
import {
  convergenceOwnerFenceReading,
  knowledgeOutputCommitGrant,
  readConvergenceOwnerFence,
} from "../src/convergence-owner-fence.js";
import { CONVERGENCE_OWNER_LEASE_TTL_MS } from "../src/convergence-owner-verdict.js";
import { commitFreshnessPaths } from "../src/freshness-commit.js";
import { fixture } from "./fixture.js";
import { peerHost, writeHostConfig } from "./convergence-owner-hosts.js";

const execute = promisify(execFile);
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Host {
  label: string;
  root: string;
  storage: ProjectStorage;
  ownership: () => ConvergenceOwnership;
}

/**
 * Two checkouts of one repository. ADR-0694: every host is standalone unless an operator wrote a
 * configuration that still names the retired Hub, which this fixture writes without a derivation
 * marker, so Lervo treats it as operator-owned.
 */
async function twoHosts(
  options: { macMode?: "hub" | "standalone"; peerMode?: "hub" | "standalone" } = {},
) {
  // Starts at the real time so commit paths, which read the wall clock, see the same instant.
  let clock = Date.now();
  const now = () => clock;
  const f = await fixture(true);
  const peer = await peerHost({ sourceRoot: f.root, directory: f.directory });
  cleanups.push(async () => {
    await f.storage.close();
    await peer.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  await writeHostConfig(f.root, {
    hostId: `hst_${"1".repeat(32)}`,
    label: "mac",
    mode: options.macMode ?? "standalone",
  });
  await writeHostConfig(peer.root, {
    hostId: `hst_${"2".repeat(32)}`,
    label: "wsl",
    mode: options.peerMode ?? "hub",
  });
  const host = (label: string, root: string, storage: ProjectStorage): Host => ({
    label,
    root,
    storage,
    // A fresh instance per call models a process restart; durable state lives in the fence.
    ownership: () => new ConvergenceOwnership({ storage, provider: "claude", now }),
  });
  return {
    mac: host("mac", f.root, f.storage),
    wsl: host("wsl", peer.root, peer.storage),
    advance: (milliseconds: number) => {
      clock += milliseconds;
    },
    now,
  };
}

function ownerEvents(storage: ProjectStorage) {
  return storage.events
    .list({ limit: 100 })
    .filter((event) => event.type === "knowledge.convergence.owner.changed")
    .map((event) => event.payload as Record<string, unknown>);
}

describe("convergence ownership on one host (ADR-0694)", () => {
  it(
    "owns standalone, records the holder once, and survives restarts",
    { timeout: 120_000 },
    async () => {
      const { mac, now } = await twoHosts();
      const first = await mac.ownership().observe();
      expect(first).toMatchObject({
        role: "owner",
        reason: "standalone_owner",
        mode: "standalone",
      });
      expect(await knowledgeOutputCommitGrant(mac.root, now())).toEqual({
        allowed: true,
        hostHash: first.hostHash,
      });
      // A restart keeps ownership and records no second holder change.
      expect(await mac.ownership().observe()).toMatchObject({ role: "owner" });
      expect(ownerEvents(mac.storage)).toEqual([
        expect.objectContaining({
          holderHostHash: first.hostHash,
          previousHolderHostHash: null,
          observerHostHash: first.hostHash,
          generation: null,
          mode: "standalone",
          reason: "standalone",
        }),
      ]);
      expect(JSON.stringify(ownerEvents(mac.storage))).not.toContain("mac");
    },
  );

  it(
    "keeps an operator-written Hub configuration read-only and names the retired Hub",
    { timeout: 120_000 },
    async () => {
      const { wsl, now } = await twoHosts();
      const path = resolve(wsl.root, ".lervo/state/knowledge/convergence-owner-host.json");
      const before = await readFile(path, "utf8");
      const verdict = await wsl.ownership().observe();
      expect(verdict).toMatchObject({
        role: "unverifiable",
        reason: "convergence_owner_hub_retired",
        mode: "hub",
        holder: null,
      });
      expect((await readConvergenceOwnerFence(wsl.root))?.verdict).toEqual(verdict);
      expect(await knowledgeOutputCommitGrant(wsl.root, now())).toMatchObject({ allowed: false });
      // Lervo never rewrites the operator's file, and records no holder.
      expect(await readFile(path, "utf8")).toBe(before);
      expect(ownerEvents(wsl.storage)).toEqual([]);
    },
  );

  it("releases on request and yields for one lease lifetime", { timeout: 120_000 }, async () => {
    const { mac, advance } = await twoHosts();
    const owner = await mac.ownership().observe();
    expect(await mac.ownership().release()).toEqual({
      verdict: expect.objectContaining({
        role: "yielding",
        reason: "convergence_owner_released",
      }),
    });
    expect(ownerEvents(mac.storage).at(-1)).toMatchObject({
      holderHostHash: null,
      previousHolderHostHash: owner.hostHash,
      reason: "release",
    });
    expect(await mac.ownership().observe()).toMatchObject({ role: "yielding" });
    advance(CONVERGENCE_OWNER_LEASE_TTL_MS + 1);
    expect(await mac.ownership().observe()).toMatchObject({ role: "owner" });
  });

  it(
    "never commits knowledge outputs on the non-owner and names the owner in its commit",
    { timeout: 120_000 },
    async () => {
      // The peer's hand-written Hub configuration keeps it a non-owner (ADR-0694).
      const { mac, wsl } = await twoHosts();
      const owner = await mac.ownership().observe();
      expect(await wsl.ownership().observe()).toMatchObject({ role: "unverifiable" });
      const commit = (host: Host) =>
        commitFreshnessPaths({
          repositoryRoot: host.root,
          paths: ["docs/specs/runtime.md"],
          subject: "docs: refresh runtime",
          trailer: { key: "Lervo-Freshness-Candidate", candidateId: "kfresh_fixture" },
        });
      for (const host of [mac, wsl])
        await writeFile(
          resolve(host.root, "docs/specs/runtime.md"),
          `# Runtime\n\nRefreshed on ${host.label}.\n`,
        );
      const [macCommit, wslCommit] = [await commit(mac), await commit(wsl)];
      expect(macCommit).toMatch(/^[a-f0-9]{40}$/u);
      expect(wslCommit).toBeNull();
      const { stdout } = await execute("git", ["-C", mac.root, "log", "-1", "--format=%B"]);
      expect(stdout).toContain(`Lervo-Convergence-Host: ${owner.hostHash}`);
      // The non-owner's bytes stay in its working tree for the owner, never in its history.
      expect(await readFile(resolve(wsl.root, "docs/specs/runtime.md"), "utf8")).toContain("wsl");
      const { stdout: wslLog } = await execute("git", ["-C", wsl.root, "log", "--format=%an"]);
      expect(wslLog).not.toContain("Lervo Knowledge");
    },
  );

  it(
    "surfaces contention when a standalone host sees another host's fresh knowledge commit",
    { timeout: 120_000 },
    async () => {
      const { mac, wsl } = await twoHosts({ peerMode: "standalone" });
      const clock = () => Date.now();
      const owner = await new ConvergenceOwnership({
        storage: mac.storage,
        provider: "claude",
        now: clock,
      }).observe();
      expect(
        await new ConvergenceOwnership({
          storage: wsl.storage,
          provider: "claude",
          now: clock,
        }).observe(),
      ).toMatchObject({ role: "owner", reason: "standalone_owner", mode: "standalone" });
      await writeFile(resolve(mac.root, "docs/specs/runtime.md"), "# Runtime\n\nOwner edit.\n");
      expect(
        await commitFreshnessPaths({
          repositoryRoot: mac.root,
          paths: ["docs/specs/runtime.md"],
          subject: "docs: refresh runtime",
          trailer: { key: "Lervo-Freshness-Candidate", candidateId: "kfresh_fixture" },
        }),
      ).not.toBeNull();
      await execute("git", ["-C", wsl.root, "pull", "--quiet", "--ff-only", "origin", "main"]);
      const contended = await new ConvergenceOwnership({
        storage: wsl.storage,
        provider: "claude",
        now: clock,
      }).observe();
      expect(contended).toMatchObject({
        role: "contended",
        reason: "convergence_owner_contended",
        holder: { hostHash: owner.hostHash },
      });
      expect(await knowledgeOutputCommitGrant(wsl.root)).toEqual({
        allowed: false,
        reason: "convergence_owner_contended",
      });
    },
  );

  it("reads fences written before failure causes existed and rejects unknown causes", async () => {
    const { mac } = await twoHosts();
    const verdict = await mac.ownership().observe();
    const path = resolve(mac.root, ".lervo/state/knowledge/convergence-owner.json");
    const legacy = { schemaVersion: 1, recordedHolderKey: null, verdict };
    await writeFile(path, JSON.stringify(legacy));
    expect(await readConvergenceOwnerFence(mac.root)).toEqual(legacy);
    await writeFile(
      path,
      JSON.stringify({ ...legacy, verdict: { ...verdict, failureCode: "made_up" } }),
    );
    expect(await readConvergenceOwnerFence(mac.root)).toBeNull();
    await writeFile(
      path,
      JSON.stringify({ ...legacy, verdict: { ...verdict, failureCode: null, httpStatus: 42 } }),
    );
    expect(await readConvergenceOwnerFence(mac.root)).toBeNull();
    // A fence that is there and does not read is told apart from one that is not there.
    expect(await convergenceOwnerFenceReading(mac.root)).toBe("unreadable");
    await rm(path);
    expect(await convergenceOwnerFenceReading(mac.root)).toBeNull();
  });

  it("fails closed on an invalid host configuration", { timeout: 120_000 }, async () => {
    const { mac } = await twoHosts();
    await writeFile(
      resolve(mac.root, ".lervo/state/knowledge/convergence-owner-host.json"),
      '{"schemaVersion":1}',
    );
    expect(await mac.ownership().observe()).toMatchObject({
      role: "unverifiable",
      reason: "convergence_owner_host_invalid",
    });
    expect(await knowledgeOutputCommitGrant(mac.root)).toMatchObject({ allowed: false });
  });
});
