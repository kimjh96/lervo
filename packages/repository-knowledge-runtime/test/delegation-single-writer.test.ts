import { execFile } from "node:child_process";
import { cp, mkdir, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import { loadProjectManifest, resolveProjectPaths } from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import { afterEach, describe, expect, it } from "vitest";

import { readConvergenceContinuityState } from "../src/continuity-state.js";
import { ConvergenceContinuity } from "../src/convergence-continuity.js";
import { ConvergenceOwnership } from "../src/convergence-owner.js";
import { CONVERGENCE_OWNER_HOST_PATH } from "../src/convergence-owner-host.js";
import { CONVERGENCE_DELEGATION_PATH, loadConvergenceDelegation } from "../src/delegation.js";
import { writeHostConfig } from "./convergence-owner-hosts.js";
import { fixture } from "./fixture.js";

const execute = promisify(execFile);
const DAY = 24 * 60 * 60_000;
type Fixture = Awaited<ReturnType<typeof fixture>>;
interface Host {
  label: "mac" | "wsl";
  root: string;
  storage: ProjectStorage;
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function openStorage(root: string): Promise<ProjectStorage> {
  const paths = resolveProjectPaths(root);
  await mkdir(paths.data, { recursive: true });
  const manifest = await loadProjectManifest(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: manifest.projectId,
    writableEventSchemaVersion: 4,
  });
  const artifacts = await FileSystemCas.open(paths.cas);
  return {
    manifest,
    paths,
    events,
    artifacts,
    writableEventSchemaVersion: 4,
    close: async () => events.close(),
  };
}

/**
 * Two checkouts of one repository that hold the same tracked files, agents, and delegation bytes
 * and differ only in host-local state. ADR-0694: WSL keeps a hand-written host configuration that
 * still names the retired Hub, so its ownership is unverifiable. `trackDelegation` commits the
 * delegation, as the plen history does.
 */
async function twoHosts(trackDelegation: boolean): Promise<{
  mac: Host;
  wsl: Host;
  policyPath: string;
}> {
  const f: Fixture = await fixture(true);
  cleanups.push(async () => {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  if (trackDelegation) {
    await execute("git", ["-C", f.root, "add", "-f", CONVERGENCE_DELEGATION_PATH]);
    await execute("git", [
      "-C",
      f.root,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@lervo.invalid",
      "commit",
      "--quiet",
      "-m",
      "track the reviewed delegation",
    ]);
  }
  const wslRoot = resolve(f.directory, "wsl");
  await cp(f.root, wslRoot, { recursive: true });
  await rm(resolve(wslRoot, ".lervo/state"), { recursive: true, force: true });
  await rm(resolve(wslRoot, ".lervo/data"), { recursive: true, force: true });
  await writeHostConfig(wslRoot, { hostId: `hst_${"2".repeat(32)}`, label: "wsl", mode: "hub" });
  const wslStorage = await openStorage(wslRoot);
  cleanups.push(() => wslStorage.close());
  const policyPath = resolve(f.directory, "user-state", "knowledge-continuity-policy.json");
  return {
    mac: { label: "mac", root: f.root, storage: f.storage },
    wsl: { label: "wsl", root: wslRoot, storage: wslStorage },
    policyPath,
  };
}

function fleet(policyPath: string, clock: { now: number }) {
  return {
    continuity: (host: Host) =>
      new ConvergenceContinuity({
        providerAdmission: async () => null,
        storage: host.storage,
        policyPath,
        publication: async () => null,
        hostLabel: host.label,
        now: () => clock.now,
      }),
    ownership: (host: Host) =>
      new ConvergenceOwnership({
        storage: host.storage,
        provider: "claude",
        now: () => clock.now,
      }),
  };
}

const bytes = (host: Host) => readFile(resolve(host.root, CONVERGENCE_DELEGATION_PATH), "utf8");
const continued = (host: Host) =>
  host.storage.events
    .list({ limit: 500 })
    .filter((event) => event.type === "knowledge.convergence.delegation.continued")
    .map((event) => event.payload as { action: string; source: string; sourceHostHash: unknown });

describe("one writer per delegation renewal (ADR-0478)", () => {
  it("renews only on the owner and never on a host whose ownership is unverifiable (ADR-0694)", async () => {
    const { mac, wsl, policyPath } = await twoHosts(false);
    const clock = { now: Date.now() };
    const hosts = fleet(policyPath, clock);
    const committed = await bytes(mac);
    // First cycle on each host: the standing policy and no ownership verdict yet.
    await hosts.continuity(mac).reconcile();
    await hosts.continuity(wsl).reconcile();
    expect(await bytes(mac)).toBe(committed);
    expect(await bytes(wsl)).toBe(committed);
    expect((await hosts.ownership(mac).observe()).role).toBe("owner");
    expect(await hosts.ownership(wsl).observe()).toMatchObject({
      role: "unverifiable",
      reason: "convergence_owner_hub_retired",
    });

    // Both hosts are inside the renewal window; only the owner writes.
    const wslState = await hosts.continuity(wsl).reconcile({ force: true });
    expect(await bytes(wsl)).toBe(committed);
    expect(continued(wsl)).toEqual([]);
    expect(wslState?.lastContinuation).toBeNull();
    clock.now += 12 * 60_000;
    const macState = await hosts.continuity(mac).reconcile({ force: true });
    expect(macState?.lastContinuation).toMatchObject({ action: "renewed", source: "renewal" });
    const renewed = (await loadConvergenceDelegation(mac.root))!.delegation;
    const original = JSON.parse(committed) as { expiresAt: string; review: { reviewedAt: string } };
    expect(renewed.expiresAt).toBe(
      new Date(Date.parse(original.expiresAt) + 30 * DAY).toISOString(),
    );
    expect(renewed.review.reviewedAt).toBe(original.review.reviewedAt);

    // Nothing is due any more on the owner, and the other host still writes nothing.
    clock.now += 60_000;
    await hosts.continuity(mac).reconcile({ force: true });
    await hosts.continuity(wsl).reconcile({ force: true });
    expect(await bytes(wsl)).toBe(committed);
    expect(continued(mac).map((event) => event.action)).toEqual(["renewed"]);
    expect(continued(wsl)).toEqual([]);
  });

  it("renews a tracked delegation to the same bytes once the other host owns (ADR-0694)", async () => {
    const { mac, wsl, policyPath } = await twoHosts(true);
    const clock = { now: Date.now() };
    const hosts = fleet(policyPath, clock);
    const committed = await bytes(mac);
    await hosts.continuity(mac).reconcile();
    expect((await hosts.ownership(mac).observe()).role).toBe("owner");
    await hosts.continuity(mac).reconcile({ force: true });
    const ownerBytes = await bytes(mac);
    expect(ownerBytes).not.toBe(committed);

    await hosts.continuity(wsl).reconcile();
    expect((await hosts.ownership(wsl).observe()).role).toBe("unverifiable");
    await hosts.continuity(wsl).reconcile({ force: true });
    expect(await bytes(wsl)).toBe(committed);
    expect(continued(wsl)).toEqual([]);

    // The operator removes the file that names the retired Hub: WSL derives standalone, owns, and
    // renews from the previous delegation and the policy alone, so it writes what the Mac wrote.
    await rm(resolve(wsl.root, CONVERGENCE_OWNER_HOST_PATH));
    await hosts.continuity(wsl).reconcile({ force: true });
    expect((await hosts.ownership(wsl).observe()).role).toBe("owner");
    const takeover = await hosts.continuity(wsl).reconcile({ force: true });
    expect(takeover?.lastContinuation).toMatchObject({ action: "renewed", source: "renewal" });
    expect(await bytes(wsl)).toBe(ownerBytes);
    expect((await readConvergenceContinuityState(wsl.root))?.delegation.state).toBe("active");
  });
});
