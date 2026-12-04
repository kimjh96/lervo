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
const publication = {
  remote: "origin",
  baseBranch: "main",
  branch: "lervo/knowledge-outputs",
  merge: "when_checks_pass" as const,
  scope: "delegation" as const,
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
    publication: async () => publication,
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

  it("derives standalone with publication for an unconfigured checkout (ADR-0694)", async () => {
    const root = await checkout();
    expect(await derive(root)).toEqual({
      derivation: { status: "derived", mode: "standalone" },
      publication: "configured",
    });
    expect((await readConvergenceOwnerHost(root))?.config).toEqual({
      schemaVersion: 1,
      hostId: `hst_${"1".repeat(32)}`,
      hostLabel: "wsl",
      coordination: { mode: "standalone" },
      publication,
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

  it("turns a Hub configuration it wrote standalone, keeping hostId and publication (ADR-0694)", async () => {
    for (const marker of [
      { source: "node_runtime" as const },
      { source: "host_repository" as const, unproven: true as const },
    ]) {
      const root = await checkout();
      const before = await derivedHubConfig(root, marker);
      // A failed publication probe keeps the setting the Hub-mode file carried.
      const result = await derive(root, {
        publication: async () => null,
        now: new Date("2026-10-06T06:00:00.000Z"),
      });
      expect(result).toEqual({
        derivation: { status: "derived", mode: "standalone" },
        publication: "configured",
      });
      expect((await readConvergenceOwnerHost(root))?.config).toEqual({
        schemaVersion: 1,
        hostId: before.hostId,
        hostLabel: "wsl",
        coordination: { mode: "standalone" },
        publication,
      });
      // The old marker is rewritten: no Hub source and no `unproven` flag remain.
      const written = await readMarker(root);
      expect(written).toMatchObject({ source: "none" });
      expect(written).not.toHaveProperty("unproven");
    }
  });

  it("turns a Hub configuration it wrote standalone even when the publication probe throws (ADR-0694)", async () => {
    const root = await checkout();
    const before = await derivedHubConfig(root, { source: "node_runtime" });
    const result = await derive(root, {
      publication: () => Promise.reject(new Error("gh is not reachable")),
      now: new Date("2026-10-06T06:00:00.000Z"),
    });
    expect(result).toEqual({
      derivation: { status: "derived", mode: "standalone" },
      publication: "configured",
    });
    // Nothing is left for the owner check to read as an operator-written Hub file.
    expect((await readConvergenceOwnerHost(root))?.config).toMatchObject({
      hostId: before.hostId,
      coordination: { mode: "standalone" },
      publication,
    });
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

  it("publishes from a standalone owner and probes the setting every six hours (ADR-0694)", async () => {
    const root = await checkout();
    let probes = 0;
    const probe = async () => {
      probes += 1;
      return publication;
    };
    expect(await derive(root, { publication: probe })).toEqual({
      derivation: { status: "derived", mode: "standalone" },
      publication: "configured",
    });
    await derive(root, { publication: probe });
    expect(probes).toBe(1);
    await derive(root, { publication: probe, now: new Date("2026-10-06T06:00:00.000Z") });
    expect(probes).toBe(2);
    // Without an origin or an authenticated gh, the standalone owner reports it unavailable.
    const bare = await checkout();
    expect((await derive(bare, { publication: async () => null })).publication).toBe("unavailable");
  });

  it("never rewrites an operator-written Hub configuration (ADR-0694)", async () => {
    const root = await checkout();
    await writeHostConfig(root, { hostId: `hst_${"3".repeat(32)}`, label: "mac", mode: "hub" });
    const before = await readFile(resolve(root, CONVERGENCE_OWNER_HOST_PATH), "utf8");
    expect(await derive(root)).toEqual({
      derivation: { status: "operator" },
      publication: "not_applicable",
    });
    expect(await readFile(resolve(root, CONVERGENCE_OWNER_HOST_PATH), "utf8")).toBe(before);
  });

  it("probes publication again only after six hours", async () => {
    const root = await checkout();
    let probes = 0;
    const unavailable = async () => {
      probes++;
      return null;
    };
    await derive(root, { publication: unavailable });
    await derive(root, { publication: unavailable, now: new Date("2026-10-06T05:00:00.000Z") });
    expect(probes).toBe(1);
    const result = await derive(root, { now: new Date("2026-10-06T06:00:00.000Z") });
    expect(result.publication).toBe("configured");
  });

  it("corrects a derived base branch when the remote's default differs, and keeps it when the probe fails", async () => {
    const root = await checkout();
    await derive(root, { publication: async () => ({ ...publication, baseBranch: "fix/home" }) });
    expect((await readConvergenceOwnerHost(root))?.config.publication?.baseBranch).toBe("fix/home");
    // Within the interval the setting stays as derived.
    await derive(root, { now: new Date("2026-10-06T05:59:00.000Z") });
    expect((await readConvergenceOwnerHost(root))?.config.publication?.baseBranch).toBe("fix/home");
    const corrected = await derive(root, { now: new Date("2026-10-06T06:00:00.000Z") });
    expect(corrected.derivation.status).toBe("derived");
    expect((await readConvergenceOwnerHost(root))?.config.publication).toEqual(publication);
    await derive(root, {
      publication: async () => null,
      now: new Date("2026-10-06T12:00:00.000Z"),
    });
    expect((await readConvergenceOwnerHost(root))?.config.publication).toEqual(publication);
  });

  it("migrates the fixed roots a derived configuration holds to the delegation scope", async () => {
    const root = await checkout();
    const { scope: _scope, ...target } = publication;
    const legacy = { ...target, allowedRoots: ["docs/", ".lervo/knowledge/"] };
    await derive(root, { publication: async () => legacy });
    expect((await readConvergenceOwnerHost(root))?.config.publication).toEqual(legacy);
    let probes = 0;
    const result = await derive(root, {
      publication: async () => {
        probes++;
        return null;
      },
      now: new Date("2026-10-06T01:00:00.000Z"),
    });
    expect(probes).toBe(0);
    expect(result.derivation.status).toBe("derived");
    expect((await readConvergenceOwnerHost(root))?.config.publication).toEqual(publication);
  });

  it("keeps an ignore list the operator added to a derived configuration (ADR-0596)", async () => {
    const root = await checkout();
    await derive(root);
    const path = resolve(root, CONVERGENCE_OWNER_HOST_PATH);
    const written = JSON.parse(await readFile(path, "utf8")) as {
      publication: Record<string, unknown>;
    };
    const checks = { ignore: ["Vercel – web"] };
    written.publication.checks = checks;
    await writeFile(path, JSON.stringify(written));
    await chmod(path, 0o600);
    // The list does not turn the file into an operator configuration: derivation still follows
    // the remote and carries the list into what it writes.
    const corrected = await derive(root, {
      publication: async () => ({ ...publication, baseBranch: "trunk" }),
      now: new Date("2026-10-06T06:00:00.000Z"),
    });
    expect(corrected.derivation.status).toBe("derived");
    expect((await readConvergenceOwnerHost(root))?.config.publication).toEqual({
      ...publication,
      baseBranch: "trunk",
      checks,
    });
    const again = await derive(root, {
      publication: async () => ({ ...publication, baseBranch: "trunk" }),
      now: new Date("2026-10-06T12:00:00.000Z"),
    });
    expect(again.derivation.status).toBe("unchanged");
  });

  it("leaves an operator configuration's publication setting alone", async () => {
    const root = await checkout();
    await writeHostConfig(root, { hostId: `hst_${"4".repeat(32)}`, label: "mac", mode: "hub" });
    const before = await readFile(resolve(root, CONVERGENCE_OWNER_HOST_PATH), "utf8");
    await derive(root, {
      publication: async () => ({ ...publication, baseBranch: "trunk" }),
      now: new Date("2026-10-07T00:00:00.000Z"),
    });
    expect(await readFile(resolve(root, CONVERGENCE_OWNER_HOST_PATH), "utf8")).toBe(before);
  });
});
