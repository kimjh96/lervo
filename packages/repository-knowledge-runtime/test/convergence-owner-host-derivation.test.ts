import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  CONVERGENCE_OWNER_HOST_PATH,
  readConvergenceOwnerHost,
  type ConvergenceOwnerHostConfig,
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
    hostLabel: "wsl",
    now: new Date("2026-10-06T00:00:00.000Z"),
    random: () => "1".repeat(32),
    ...overrides,
  });
}

/** A Hub-mode configuration an earlier release derived, with the marker it wrote beside it. */
async function derivedHubConfig(
  root: string,
  marker: { source: "node_runtime" | "host_repository"; unproven?: true },
): Promise<ConvergenceOwnerHostConfig> {
  const config: ConvergenceOwnerHostConfig = {
    schemaVersion: 1,
    hostId: `hst_${"5".repeat(32)}`,
    hostLabel: "wsl",
    coordination: { mode: "hub", hub },
    publication,
  };
  await mkdir(resolve(root, ".lervo/state/knowledge"), { recursive: true, mode: 0o700 });
  await writeFile(resolve(root, CONVERGENCE_OWNER_HOST_PATH), JSON.stringify(config), {
    mode: 0o600,
  });
  await writeFile(
    resolve(root, CONVERGENCE_OWNER_HOST_DERIVATION_PATH),
    JSON.stringify({
      schemaVersion: 1,
      configHash: convergenceOwnerHostConfigHash(config),
      source: marker.source,
      derivedAt: "2026-10-01T00:00:00.000Z",
      publicationProbedAt: "2026-10-05T23:00:00.000Z",
      ...(marker.unproven === undefined ? {} : { unproven: true }),
    }),
    { mode: 0o600 },
  );
  return config;
}

async function readMarker(root: string): Promise<Record<string, unknown>> {
  return JSON.parse(
    await readFile(resolve(root, CONVERGENCE_OWNER_HOST_DERIVATION_PATH), "utf8"),
  ) as Record<string, unknown>;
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

  it("derives standalone for an unconfigured checkout (ADR-0694)", async () => {
    const root = await checkout();
    expect(await derive(root)).toEqual({
      derivation: { status: "derived", mode: "standalone" },
    });
    expect((await readConvergenceOwnerHost(root))?.config).toEqual({
      schemaVersion: 1,
      hostId: `hst_${"1".repeat(32)}`,
      hostLabel: "wsl",
      coordination: { mode: "standalone" },
    });
    expect((await stat(resolve(root, CONVERGENCE_OWNER_HOST_PATH))).mode & 0o777).toBe(0o600);
    expect((await derive(root)).derivation.status).toBe("unchanged");
    expect(await readMarker(root)).toMatchObject({ source: "none" });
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
      coordination: { mode: "standalone" },
    });
  });

  it("turns a Hub configuration it wrote standalone, keeping hostId and dropping publication (ADR-0694, ADR-0708)", async () => {
    for (const marker of [
      { source: "node_runtime" as const },
      { source: "host_repository" as const, unproven: true as const },
    ]) {
      const root = await checkout();
      const before = await derivedHubConfig(root, marker);
      const result = await derive(root, { now: new Date("2026-10-06T06:00:00.000Z") });
      expect(result).toEqual({ derivation: { status: "derived", mode: "standalone" } });
      expect((await readConvergenceOwnerHost(root))?.config).toEqual({
        schemaVersion: 1,
        hostId: before.hostId,
        hostLabel: "wsl",
        coordination: { mode: "standalone" },
      });
      // The old marker is rewritten: no Hub source and no `unproven` flag remain.
      const written = await readMarker(root);
      expect(written).toMatchObject({ source: "none" });
      expect(written).not.toHaveProperty("unproven");
    }
  });

  it("rewrites an old marker to source none even when the configuration is unchanged", async () => {
    const root = await checkout();
    await derive(root);
    const marker = await readMarker(root);
    await writeFile(
      resolve(root, CONVERGENCE_OWNER_HOST_DERIVATION_PATH),
      JSON.stringify({ ...marker, source: "node_runtime", unproven: true }),
      { mode: 0o600 },
    );
    expect((await derive(root)).derivation.status).toBe("unchanged");
    const written = await readMarker(root);
    expect(written).toMatchObject({ source: "none", configHash: marker.configHash });
    expect(written).not.toHaveProperty("unproven");
  });

  it("never rewrites an operator-written Hub configuration (ADR-0694)", async () => {
    const root = await checkout();
    await writeHostConfig(root, { hostId: `hst_${"3".repeat(32)}`, label: "mac", mode: "hub" });
    const before = await readFile(resolve(root, CONVERGENCE_OWNER_HOST_PATH), "utf8");
    expect(await derive(root)).toEqual({
      derivation: { status: "operator" },
    });
    expect(await readFile(resolve(root, CONVERGENCE_OWNER_HOST_PATH), "utf8")).toBe(before);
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
    expect((await derive(root)).derivation).toEqual({ status: "derived", mode: "standalone" });
    expect((await readConvergenceOwnerHost(root))?.config.publication).toBeUndefined();
    expect((await derive(root)).derivation.status).toBe("unchanged");
  });
});
