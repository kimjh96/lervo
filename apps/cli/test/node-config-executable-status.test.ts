import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { nodeFleetServiceTargetPath } from "@lervo/repository-registry";
import { afterEach, describe, expect, it } from "vitest";

import { inspectRegisteredNodeExecutables } from "../src/node-config-executable-status.js";
import type { NodeFleetStatusReport } from "../src/node-fleet-apply-contract.js";
import { formatNodeFleetStatus } from "../src/node-fleet-status-format.js";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const registration = {
  serviceManager: "systemd" as const,
  serviceIdentity: "lervo-node-0123456789abcdef.service",
};

async function fixture(cliBundle: (home: string) => string) {
  const home = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-node-executables-status-")));
  directories.push(home);
  const repository = resolve(home, "repository");
  await mkdir(repository);
  const token = resolve(home, "node.token");
  const config = resolve(home, "node-runtime.json");
  await writeFile(token, "fixture-token\n", { mode: 0o600 });
  await writeFile(
    config,
    `${JSON.stringify({
      schemaVersion: 1,
      repositoryRoot: repository,
      // ADR-0694: Hub settings an earlier release wrote are ignored, never read for executables.
      hub: {
        baseUrl: "https://hub.example.test/",
        bearerTokenFile: token,
        destinationId: "hub:fixture",
        hubIdentityHash: `sha256:${"a".repeat(64)}`,
      },
      sync: { workerId: "node:fixture" },
      outcomeSupervision: {
        binding: {
          supervisionId: "supervision.local",
          workstreamId: `wks_${"a".repeat(24)}`,
          ownerAgentId: `agt_${"b".repeat(24)}`,
          mandateHash: `sha256:${"c".repeat(64)}`,
        },
        runtimeReadiness: {
          providerExecutables: { codex: process.execPath },
          providerLoginContexts: { codex: { homeDirectory: home, configurationDirectory: home } },
          verificationTools: {},
          workerWorkspace: {
            parentDirectory: resolve(home, "workers"),
            baseCommit: "a".repeat(40),
            integrationTargetDigest: `sha256:${"b".repeat(64)}`,
          },
        },
        ownerReasoning: { provider: "codex", reservedTokens: 100 },
        managedExecution: { nodeExecutable: process.execPath, cliBundle: cliBundle(home) },
      },
    })}\n`,
    { mode: 0o600 },
  );
  const definition = nodeFleetServiceTargetPath(
    home,
    registration.serviceManager,
    registration.serviceIdentity,
  );
  await mkdir(resolve(definition, ".."), { recursive: true });
  await writeFile(
    definition,
    `[Service]\nExecStart="${resolve(home, "launcher")}" --config "${config}"\n`,
    { mode: 0o600 },
  );
  await chmod(definition, 0o600);
  return home;
}

describe("repository Node status configured executables (ADR-0488)", () => {
  it("reports a removed CLI install by field and path before a restart", async () => {
    const pinned = (home: string) =>
      `${home}/.local/lib/lervo-cli/convergence-0.18.0/node_modules/@lervo/cli/dist/bin.js`;
    const home = await fixture(pinned);

    const report = await inspectRegisteredNodeExecutables({ registration, homeDirectory: home });

    expect(report).toEqual({
      status: "attention",
      missing: [
        {
          field: "outcomeSupervision.managedExecution.cliBundle",
          path: pinned(home),
          kind: "lervo_cli",
          problem: "missing",
        },
      ],
      pinnedFields: ["outcomeSupervision.managedExecution.cliBundle"],
    });
  });

  it("is ready when every configured executable resolves", async () => {
    const home = await fixture(() => process.execPath);
    await expect(
      inspectRegisteredNodeExecutables({ registration, homeDirectory: home }),
    ).resolves.toEqual({ status: "ready", missing: [], pinnedFields: [] });
  });

  it("is unavailable when the service definition cannot be read", async () => {
    const home = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-node-executables-none-")));
    directories.push(home);
    await expect(
      inspectRegisteredNodeExecutables({ registration, homeDirectory: home }),
    ).resolves.toEqual({ status: "unavailable", missing: [], pinnedFields: [] });
  });

  it("renders missing executables with the upgrade remedy", () => {
    const report: NodeFleetStatusReport = {
      schemaVersion: 1,
      status: "degraded",
      instances: [
        {
          projectId: "prj_fixture01",
          serviceInstanceId: "nfi_0123456789abcdef",
          repositoryRoot: "/repository",
          destinationId: "hub:fixture",
          runtimeVersion: "0.20.0",
          service: { managerAvailable: true, installed: true, active: true, enabled: true },
          runtime: {
            status: "ready",
            sync: "ready",
            workstreamReplication: "ready",
            workspaceCoordination: "disabled",
            remoteControl: "ready",
            conversation: "ready",
            supervision: "disabled",
            updatedAt: "2026-10-07T00:00:00.000Z",
          },
          recoveryAction: "none",
          configuredExecutables: {
            status: "attention",
            missing: [
              {
                field: "discordConversations[0].deliberation.cliExecutable",
                path: "/old/dist/bin.js",
                kind: "lervo_cli",
                problem: "missing",
              },
            ],
            pinnedFields: ["discordConversations[0].deliberation.cliExecutable"],
          },
        },
      ],
    };
    expect(formatNodeFleetStatus(report)).toBe(
      [
        "Repository Node fleet: degraded",
        "prj_fixture01 · nfi_0123456789abcdef · ready",
        "  sync=ready; workstream=ready; remote=ready; recovery=none",
        "  executables=attention; pinned=1",
        "  missing discordConversations[0].deliberation.cliExecutable: /old/dist/bin.js",
        "  Run `lervo upgrade` in this repository to point these fields at the host's stable CLI.",
        "",
      ].join("\n"),
    );
  });
});
