import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  CONVERGENCE_OWNER_HOST_PATH,
  readConvergenceOwnerHost,
} from "../src/convergence-owner-host.js";
import {
  CONVERGENCE_OWNER_HOST_DERIVATION_PATH,
  convergenceHostLabel,
  convergenceOwnerHostConfigHash,
  deriveConvergenceOwnerHost,
} from "../src/convergence-owner-host-derivation.js";
import { writeHostConfig } from "./convergence-owner-hosts.js";

const hub = {
  baseUrl: "https://hub.example/",
  bearerTokenFile: "/owner-only/hub-token",
  destinationId: "hub:primary",
  hubIdentityHash: `sha256:${"a".repeat(64)}`,
};
/** The publication setting a host record of 2026-12-03 still carries (ADR-0708 retired it). */
const publication = {
  remote: "origin",
  baseBranch: "main",
  branch: "lervo/knowledge-outputs",
  merge: "when_checks_pass",
  scope: "delegation",
};
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function checkout(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-owner-host-derivation-"));
  directories.push(root);
  return root;
}

function derive(
  root: string,
  overrides: Partial<Parameters<typeof deriveConvergenceOwnerHost>[0]> = {},
) {
  return deriveConvergenceOwnerHost({
    root,
    candidates: [{ source: "node_runtime", hub }],
    probe: async () => null,
    hostLabel: "wsl",
    now: new Date("2026-10-06T00:00:00.000Z"),
    random: () => "1".repeat(32),
    ...overrides,
  });
}

describe("owner-host derivation", () => {
  it("labels hosts by role, never by address", () => {
    expect(
      convergenceHostLabel({ platform: "darwin", release: "25.5.0", hostname: "m.local" }),
    ).toBe("mac");
    expect(
      convergenceHostLabel({
        platform: "linux",
        release: "5.15.153.1-microsoft-standard-WSL2",
        hostname: "box",
      }),
    ).toBe("wsl");
    expect(convergenceHostLabel({ platform: "linux", release: "6.1", hostname: "Build_01" })).toBe(
      "build-01",
    );
  });

  it("derives Hub mode for an unconfigured checkout after a successful probe", async () => {
    const root = await checkout();
    const result = await derive(root);
    expect(result).toEqual({
      derivation: { status: "derived", mode: "hub", source: "node_runtime" },
      hubFailure: null,
    });
    const host = await readConvergenceOwnerHost(root);
    expect(host?.config).toEqual({
      schemaVersion: 1,
      hostId: `hst_${"1".repeat(32)}`,
      hostLabel: "wsl",
      coordination: { mode: "hub", hub },
    });
    expect((await stat(resolve(root, CONVERGENCE_OWNER_HOST_PATH))).mode & 0o777).toBe(0o600);
    expect((await derive(root)).derivation.status).toBe("unchanged");
  });

  it("migrates the legacy standalone default, keeping its host identity", async () => {
    const root = await checkout();
    await writeHostConfig(root, {
      hostId: `hst_${"2".repeat(32)}`,
      label: "local",
      mode: "standalone",
    });
    await derive(root);
    expect((await readConvergenceOwnerHost(root))?.config).toMatchObject({
      hostId: `hst_${"2".repeat(32)}`,
      hostLabel: "wsl",
      coordination: { mode: "hub" },
    });
  });

  it("never falls back to standalone ownership when the Hub refuses the project (ADR-0470)", async () => {
    const root = await checkout();
    const refused = await derive(root, {
      probe: async () => ({ failureCode: "hub_forbidden", httpStatus: 403 }),
    });
    expect(refused).toEqual({
      derivation: { status: "derived", mode: "hub", source: "node_runtime" },
      hubFailure: { failureCode: "hub_forbidden", httpStatus: 403 },
    });
    // The unproven coordinates make the lease unverifiable, so this host stays read-only.
    expect((await readConvergenceOwnerHost(root))?.config.coordination).toEqual({
      mode: "hub",
      hub,
    });
    // Unproven coordinates are probed again; once the Hub accepts them they are proven.
    let probes = 0;
    const accepted = await derive(root, {
      probe: async () => {
        probes += 1;
        return null;
      },
    });
    expect(probes).toBe(1);
    expect(accepted.hubFailure).toBeNull();
    expect(accepted.derivation).toMatchObject({ mode: "hub" });
  });

  const foreignToken = "/state/nodes/prj_other/secrets/hub-sync.token";
  const ownToken = "/state/nodes/prj_this/secrets/hub-sync.token";

  /** A configuration an earlier release derived from another project's coordinates and token. */
  async function borrowed(root: string, unproven: boolean) {
    await derive(root, {
      candidates: [{ source: "host_repository", hub: { ...hub, bearerTokenFile: foreignToken } }],
      probe: async () => (unproven ? { failureCode: "hub_forbidden", httpStatus: 403 } : null),
    });
  }

  it("retires a configuration pinned to another project's token (ADR-0694)", async () => {
    for (const unproven of [true, false]) {
      const root = await checkout();
      await borrowed(root, unproven);
      const hostId = (await readConvergenceOwnerHost(root))?.config.hostId;
      const result = await derive(root, { project: { projectId: "prj_this" }, candidates: [] });
      expect(result).toMatchObject({
        derivation: { status: "derived", mode: "standalone", source: "none" },
      });
      expect(result).not.toHaveProperty("credentialAbsent");
      expect((await readConvergenceOwnerHost(root))?.config).toMatchObject({
        hostId,
        coordination: { mode: "standalone" },
      });
    }
  });

  it("never holds a host on a Hub it has no credential for (ADR-0694)", async () => {
    const absent = [
      {
        source: "host_repository" as const,
        hub: { ...hub, bearerTokenFile: ownToken },
        credential: "absent" as const,
      },
    ];
    for (const unproven of [true, false]) {
      const root = await checkout();
      // Even coordinates a borrowed token once proved are another project's, so they never stay.
      await borrowed(root, unproven);
      let probes = 0;
      const local = await derive(root, {
        project: { projectId: "prj_this" },
        candidates: absent,
        probe: async () => {
          probes += 1;
          return null;
        },
      });
      expect(probes).toBe(0);
      expect(local).toMatchObject({
        derivation: { status: "derived", mode: "standalone", source: "none" },
        hubFailure: null,
      });
    }
    // A proven Hub whose own source is gone is retired although other checkouts still use it.
    const proven = await checkout();
    await derive(proven);
    expect(
      (await derive(proven, { project: { projectId: "prj_this" }, candidates: absent })).derivation,
    ).toMatchObject({ mode: "standalone" });
    // The project's own credential still coordinates it through the Hub.
    const coordinated = await checkout();
    expect(
      (
        await derive(coordinated, {
          project: { projectId: "prj_this" },
          probe: async () => null,
        })
      ).derivation,
    ).toMatchObject({ mode: "hub", source: "node_runtime" });
  });

  it("stays standalone only on a host without any Hub coordinates", async () => {
    const root = await checkout();
    expect((await derive(root, { candidates: [] })).derivation).toEqual({
      status: "derived",
      mode: "standalone",
      source: "none",
    });
  });

  it("never rewrites an operator-written configuration", async () => {
    const root = await checkout();
    await writeHostConfig(root, { hostId: `hst_${"3".repeat(32)}`, label: "mac", mode: "hub" });
    const before = await readFile(resolve(root, CONVERGENCE_OWNER_HOST_PATH), "utf8");
    expect((await derive(root)).derivation).toEqual({ status: "operator" });
    expect(await readFile(resolve(root, CONVERGENCE_OWNER_HOST_PATH), "utf8")).toBe(before);
  });

  it("follows changed coordinates of a configuration it wrote, and retires the Hub when sources vanish (ADR-0694)", async () => {
    const root = await checkout();
    await derive(root);
    const moved = { ...hub, baseUrl: "https://hub2.example/" };
    await derive(root, { candidates: [{ source: "node_runtime", hub: moved }] });
    expect((await readConvergenceOwnerHost(root))?.config.coordination).toEqual({
      mode: "hub",
      hub: moved,
    });
    // A failed probe of a still-named Hub keeps the proven coordinates (ADR-0471).
    expect(
      (
        await derive(root, {
          candidates: [{ source: "node_runtime", hub: moved }],
          probe: async () => ({ failureCode: "hub_unreachable", httpStatus: null }),
        })
      ).derivation,
    ).toEqual({ status: "unchanged", mode: "hub", source: "node_runtime" });
    const hostId = (await readConvergenceOwnerHost(root))?.config.hostId;
    expect((await derive(root, { candidates: [] })).derivation).toEqual({
      status: "derived",
      mode: "standalone",
      source: "none",
    });
    expect((await readConvergenceOwnerHost(root))?.config).toMatchObject({
      hostId,
      coordination: { mode: "standalone" },
    });
  });

  it("keeps a record of today automatic and drops its publication setting at the next write (ADR-0708)", async () => {
    const root = await checkout();
    await derive(root);
    const path = resolve(root, CONVERGENCE_OWNER_HOST_PATH);
    const config = { ...(await readConvergenceOwnerHost(root))!.config, publication };
    await writeFile(path, JSON.stringify(config));
    await chmod(path, 0o600);
    const markerPath = resolve(root, CONVERGENCE_OWNER_HOST_DERIVATION_PATH);
    const marker = JSON.parse(await readFile(markerPath, "utf8")) as Record<string, unknown>;
    await writeFile(
      markerPath,
      JSON.stringify({
        ...marker,
        configHash: convergenceOwnerHostConfigHash(config),
        publicationProbedAt: "2026-10-06T00:00:00.000Z",
      }),
    );
    await chmod(markerPath, 0o600);
    // The key still parses and still counts in the marker's hash, so Lervo still owns the file.
    expect((await readConvergenceOwnerHost(root))?.config.publication).toEqual(publication);
    const next = await derive(root);
    expect(next.derivation).toEqual({ status: "derived", mode: "hub", source: "node_runtime" });
    expect((await readConvergenceOwnerHost(root))?.config.publication).toBeUndefined();
    expect((await derive(root)).derivation.status).toBe("unchanged");
  });
});
