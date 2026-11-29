import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { openProjectStorage } from "@lervo/project-storage";
import { createLoginFixture } from "../../../packages/adapter-contract/test/login.fixture.js";
import { supervisionFixture } from "./supervision.fixture.js";
import { parseSupervisionStartupConfiguration } from "../src/supervision-startup-config.js";
import { openNodeSupervisionService } from "../src/supervision-startup.js";
import { openDeploymentSupervision } from "../src/deployment-supervision.js";
import type { NodeRuntimeConfig } from "../src/config-types.js";
import type { NodeRuntimeHealthPublisher } from "../src/health.js";
import { SupervisionTaskSource } from "../src/supervision-task-source.js";
import type { NodeRuntimeComponentHealth } from "../src/health-contract.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function fixture() {
  const f = await supervisionFixture(roots, undefined, "developer", ["allocate_existing"]);
  const login = await createLoginFixture(roots);
  const configuration = {
    binding: f.binding,
    runtimeReadiness: {
      providerExecutables: { codex: login.executable },
      providerLoginContexts: { codex: login.context },
      verificationTools: {},
      workerWorkspace: {
        parentDirectory: resolve(f.root, "workers"),
        baseCommit: "a".repeat(40),
        integrationTargetDigest: `sha256:${"b".repeat(64)}`,
      },
    },
    ownerReasoning: { provider: "codex" as const, reservedTokens: 100 },
    managedExecution: {
      nodeExecutable: process.execPath,
      cliBundle: resolve("apps/cli/dist/bin.js"),
    },
  };
  return { f, configuration };
}
it("rejects the removed goal command announcement configuration", async () => {
  const { configuration } = await fixture();
  expect(() =>
    parseSupervisionStartupConfiguration({ ...configuration, goalCommand: { announce: true } }),
  ).toThrow(/unknown fields/iu);
});

it("snapshots exact startup authority and rejects unknown fields or mismatched transport origin", async () => {
  const { f, configuration } = await fixture();
  const parsed = parseSupervisionStartupConfiguration(configuration);
  configuration.binding.ownerAgentId = `agt_${"a".repeat(24)}`;
  expect(parsed.binding.ownerAgentId).not.toBe(configuration.binding.ownerAgentId);
  expect(() => parseSupervisionStartupConfiguration({ ...parsed, approve: true })).toThrow(
    /unknown fields/iu,
  );
  const resultOrigin = {
    sourceEventId: `cve_${"3".repeat(64)}`,
    policyId: `cpp_${"4".repeat(64)}`,
    target: {
      integrationId: "itg_startupresult",
      projectId: f.owner.projectId,
      conversationId: "cnv_startupresult",
      threadId: "thd_startupthread",
    },
    actor: { kind: "agent" as const, participantId: "ptc_startupowner", roleId: f.owner.roleId },
  };
  expect(parseSupervisionStartupConfiguration({ ...parsed, resultOrigin }).resultOrigin).toEqual(
    resultOrigin,
  );
  const { binding: root, ...rest } = configuration;
  const standing = parseSupervisionStartupConfiguration({ ...rest, standing: root });
  expect(standing).toMatchObject({ binding: root, standing: true });
  expect(parseSupervisionStartupConfiguration(standing)).toEqual(standing);
  expect(() => parseSupervisionStartupConfiguration({ ...configuration, standing: root })).toThrow(
    /exactly one/iu,
  );
  expect(() => parseSupervisionStartupConfiguration(rest)).toThrow(/exactly one/iu);
  await expect(
    openNodeSupervisionService({
      repositoryRoot: f.root,
      configuration: { ...parsed, resultOrigin },
      observeHealth: async () => undefined,
    }),
  ).rejects.toThrow(/exact configured/iu);
  await expect(
    openNodeSupervisionService({
      repositoryRoot: f.root,
      configuration,
      observeHealth: async () => undefined,
    }),
  ).rejects.toThrow(/binding_invalid/iu);
});
it("keeps an installed owner dormant without a bound request and launches no provider", async () => {
  const { f, configuration } = await fixture();
  const health: NodeRuntimeComponentHealth[] = [];
  const service = await openNodeSupervisionService({
    repositoryRoot: f.root,
    configuration,
    observeHealth: async (observation) => {
      health.push(observation);
    },
  });
  try {
    service.start();
    service.start();
    await vi.waitFor(() => expect(health.length).toBeGreaterThan(0), { timeout: 10000 });
  } finally {
    await service.close();
  }
  expect(health).toContainEqual({ status: "dormant", reasonCode: "workstream_inactive" });
  expect(health.some((observation) => observation.status === "unavailable")).toBe(false);
  const storage = await openProjectStorage(f.root);
  try {
    const source = await new SupervisionTaskSource(storage, f.binding, f.ports.now).read();
    expect(source.events.filter((event) => event.type === "adapter.started")).toHaveLength(0);
    expect(source.assignments).toHaveLength(0);
  } finally {
    await storage.close();
  }
  expect(() => service.start()).toThrow(/closed/iu);
});

it("opens installed supervision without a conversation surface", async () => {
  const { f, configuration } = await fixture();
  const service = await openDeploymentSupervision({
    config: { repositoryRoot: f.root, outcomeSupervision: configuration } as NodeRuntimeConfig,
    health: { observeSupervision: async () => undefined } as unknown as NodeRuntimeHealthPublisher,
  });
  expect(service).not.toBeNull();
  await service!.close();
});
