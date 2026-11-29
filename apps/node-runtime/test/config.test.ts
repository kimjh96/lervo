import { chmod, writeFile } from "node:fs/promises";

import { createRemoteDeveloperRole } from "@lervo/managed-provider-host";
import { afterEach, describe, expect, it } from "vitest";

import {
  createManagedProviderRemoteCommandPorts,
  loadNodeRuntimeConfig,
  openNodeRuntime,
  loadNodeRuntimeConfigSnapshot,
  parseNodeRuntimeConfig,
  omitRemovedConfigFields,
  REMOVED_CONFIG_FIELDS,
  removedConfigFields,
  removedConfigFieldsWarning,
} from "../src/index.js";
import {
  availablePort,
  nodeRuntimeFixture,
  removeTemporaryRoots,
  temporaryRoot,
} from "./fixture.js";

afterEach(removeTemporaryRoots);

describe("Node runtime configuration", () => {
  it("loads strict owner-only config and resolves project and token paths from that file", async () => {
    const root = await temporaryRoot();
    const fixture = await nodeRuntimeFixture(root, await availablePort());
    await expect(loadNodeRuntimeConfig(fixture.configPath)).resolves.toMatchObject({
      repositoryRoot: fixture.repositoryRoot,
      hub: { bearerTokenFile: `${root}/hub.token` },
      sync: { workerId: "node:runtime-test" },
    });

    if (process.platform !== "win32") {
      await chmod(fixture.configPath, 0o644);
      await expect(loadNodeRuntimeConfig(fixture.configPath)).rejects.toMatchObject({
        code: "unsafe_runtime_file",
      });
    }
  });

  it("rejects plaintext Hub URLs, unknown fields, and invalid scheduler bounds", async () => {
    const root = await temporaryRoot();
    const fixture = await nodeRuntimeFixture(root, await availablePort());
    const plaintext = structuredClone(fixture.value);
    (plaintext.hub as Record<string, unknown>).baseUrl = "http://hub.example.test";
    expect(() => parseNodeRuntimeConfig(plaintext, root)).toThrow(
      expect.objectContaining({
        code: "invalid_config",
      }),
    );
    expect(() => parseNodeRuntimeConfig({ ...fixture.value, extra: true }, root)).toThrow(
      expect.objectContaining({ code: "invalid_config" }),
    );
    const invalidPoll = structuredClone(fixture.value);
    (invalidPoll.sync as Record<string, unknown>).idlePollIntervalMs = 99;
    expect(() => parseNodeRuntimeConfig(invalidPoll, root)).toThrow(
      expect.objectContaining({
        code: "invalid_config",
      }),
    );

    const direct = await loadNodeRuntimeConfig(fixture.configPath);
    direct.hub.baseUrl = "http://hub.example.test/";
    await expect(
      openNodeRuntime(direct, {
        createTransport: () => ({
          registerProject: async () => ({}),
          sendEventBatch: async () => ({}),
        }),
      }),
    ).rejects.toMatchObject({ code: "invalid_config" });

    const disabledRoot = await temporaryRoot();
    const disabled = await nodeRuntimeFixture(disabledRoot, await availablePort(), {
      hubSyncEnabled: false,
    });
    await expect(
      openNodeRuntime(await loadNodeRuntimeConfig(disabled.configPath), {
        createTransport: () => ({
          registerProject: async () => ({}),
          sendEventBatch: async () => ({}),
        }),
      }),
    ).rejects.toMatchObject({ code: "project_invalid" });
  });

  it("requires explicit Hub-coordinated workspace mode and a durable Node identity", async () => {
    const root = await temporaryRoot();
    const fixture = await nodeRuntimeFixture(root, await availablePort());
    const configured = structuredClone(fixture.value);
    configured.workspaceCoordination = {
      mode: "hub_coordinated",
      nodeId: "nod_workspace_node_01",
    };
    expect(parseNodeRuntimeConfig(configured, root)).toMatchObject({
      workspaceCoordination: {
        mode: "hub_coordinated",
        nodeId: "nod_workspace_node_01",
      },
    });
    (configured.workspaceCoordination as Record<string, unknown>).mode = "local_first";
    expect(() => parseNodeRuntimeConfig(configured, root)).toThrow(
      expect.objectContaining({ code: "invalid_config" }),
    );
  });

  it("parses fail-closed repository replica readiness bounds", async () => {
    const root = await temporaryRoot();
    const fixture = await nodeRuntimeFixture(root, await availablePort());
    const configured = structuredClone(fixture.value);
    configured.repositoryReplica = {
      required: true,
      maximumStalenessMs: 15_000,
      waitTimeoutMs: 30_000,
      pollIntervalMs: 500,
    };
    expect(parseNodeRuntimeConfig(configured, root)).toMatchObject({
      repositoryReplica: configured.repositoryReplica,
    });
    (configured.repositoryReplica as Record<string, unknown>).required = false;
    expect(() => parseNodeRuntimeConfig(configured, root)).toThrow(
      expect.objectContaining({ code: "invalid_config" }),
    );
  });

  it("ignores every shape of the removed Discord fields and reports their paths", async () => {
    const root = await temporaryRoot();
    const fixture = await nodeRuntimeFixture(root, await availablePort());
    const webhooks = [{ channelId: "1", webhookId: "2", tokenFile: "secret-webhook" }];
    const shapes: Array<[Record<string, unknown>, string[]]> = [
      [{ discordConversation: { botTokenFile: "secret-token-path" } }, ["discordConversation"]],
      [
        { discordConversations: [{ botTokenFile: "secret-token-path", allowedGuildIds: ["1"] }] },
        ["discordConversations"],
      ],
      [
        {
          discordConversation: { speaker: { kind: "webhook", webhooks } },
          discordConversations: [{ administration: { webhookCredentialDirectory: "secret-dir" } }],
        },
        ["discordConversation", "discordConversations"],
      ],
    ];
    const expected = parseNodeRuntimeConfig(fixture.value, root);
    for (const [fields, paths] of shapes) {
      const legacy = { ...fixture.value, ...fields };
      expect(parseNodeRuntimeConfig(legacy, root)).toEqual(expected);
      expect(legacy).toHaveProperty(paths[0]!);
      await writeFile(fixture.configPath, JSON.stringify(legacy), { mode: 0o600 });
      const snapshot = await loadNodeRuntimeConfigSnapshot(fixture.configPath);
      expect(snapshot.config).toEqual(expected);
      expect(snapshot.ignoredFields).toEqual(paths);
      expect(snapshot.warnings).toEqual([removedConfigFieldsWarning(paths)]);
    }
    const origin = { outcomeSupervision: { resultOrigin: { target: "secret-channel" }, kept: 1 } };
    expect(removedConfigFields(origin)).toEqual(["outcomeSupervision.resultOrigin"]);
    expect(omitRemovedConfigFields(origin)).toEqual({ outcomeSupervision: { kept: 1 } });
    const warning = removedConfigFieldsWarning([
      "discordConversations",
      ...removedConfigFields(origin),
    ]);
    expect(warning).toMatch(/^Lervo Node warning \(config_field_ignored\): /u);
    expect(warning).toContain("outcomeSupervision.resultOrigin");
    expect(warning).not.toContain("secret");
  });

  it("keeps the service transition's removed-field list equal to the Node's", async () => {
    const script = (await import(
      // @ts-expect-error The distribution scripts are plain ESM without declarations.
      "../../../scripts/distribution/lib/node-removed-discord-config.mjs"
    )) as { REMOVED_DISCORD_CONFIG_FIELDS: readonly string[] };
    expect(script.REMOVED_DISCORD_CONFIG_FIELDS).toEqual([...REMOVED_CONFIG_FIELDS]);
  });

  it("parses scoped trust key files and requires explicit command execution ports", async () => {
    const root = await temporaryRoot();
    const fixture = await nodeRuntimeFixture(root, await availablePort());
    const configured = structuredClone(fixture.value);
    configured.remoteCommands = {
      nodeId: "node_runtime_control_01",
      commandKeys: [{ keyId: "key_command_runtime_01", publicKeyFile: "keys/command.pem" }],
      policyKeys: [
        {
          keyId: "key_policy_runtime_01",
          publicKeyFile: "keys/policy.pem",
          purposes: ["snapshot", "approval", "revocation"],
        },
      ],
      idlePollIntervalMs: 100,
      retryDelayMs: 1_000,
    };
    expect(parseNodeRuntimeConfig(configured, root)).toMatchObject({
      remoteCommands: {
        nodeId: "node_runtime_control_01",
        commandKeys: [{ publicKeyFile: `${root}/keys/command.pem` }],
        policyKeys: [{ publicKeyFile: `${root}/keys/policy.pem` }],
      },
    });
    const external = structuredClone(configured);
    delete (external.remoteCommands as Record<string, unknown>).commandKeys;
    delete (external.remoteCommands as Record<string, unknown>).policyKeys;
    (external.remoteCommands as Record<string, unknown>).trustFile = "secrets/node-trust.json";
    expect(parseNodeRuntimeConfig(external, root)).toMatchObject({
      remoteCommands: { trustFile: `${root}/secrets/node-trust.json` },
    });
    const mixed = structuredClone(configured);
    (mixed.remoteCommands as Record<string, unknown>).trustFile = "secrets/node-trust.json";
    expect(() => parseNodeRuntimeConfig(mixed, root)).toThrow(
      expect.objectContaining({
        code: "invalid_config",
      }),
    );
    const hosted = structuredClone(configured);
    (hosted.remoteCommands as Record<string, unknown>).providerHost = {
      providers: ["codex", "claude"],
      roles: ["developer"],
      developerSkills: [],
      executables: { codex: "/opt/lervo/bin/codex" },
      models: { claude: "claude-sonnet-4-6" },
      reasoningEfforts: { claude: "high" },
      executionProfiles: {
        routine: {
          preferredProvider: "claude",
          providers: {
            codex: { model: "gpt-5.6-terra", reasoningEffort: "medium" },
            claude: { model: "claude-sonnet-4-6", reasoningEffort: "medium" },
          },
        },
        reasoning: {
          preferredProvider: "codex",
          providers: {
            codex: { model: "gpt-6-astra", reasoningEffort: "high" },
            claude: { model: "claude-opus-4-6", reasoningEffort: "high" },
          },
        },
        review: {
          preferredProvider: "claude",
          providers: {
            codex: { model: "gpt-6-astra", reasoningEffort: "high" },
            claude: {
              model: "claude-opus-4-6",
              reasoningEffort: "high",
              timeoutMs: 180_000,
            },
          },
        },
      },
    };
    expect(parseNodeRuntimeConfig(hosted, root)).toMatchObject({
      remoteCommands: {
        providerHost: {
          providers: ["codex", "claude"],
          roles: ["developer"],
          developerSkills: [],
          executables: { codex: "/opt/lervo/bin/codex" },
          models: { claude: "claude-sonnet-4-6" },
          reasoningEfforts: { claude: "high" },
          executionProfiles: {
            routine: { preferredProvider: "claude" },
            reasoning: { preferredProvider: "codex" },
            review: {
              preferredProvider: "claude",
              providers: { claude: { timeoutMs: 180_000 } },
            },
          },
        },
      },
    });
    const unboundedReview = structuredClone(hosted);
    const unboundedReviewProfiles = (
      (unboundedReview.remoteCommands as Record<string, unknown>).providerHost as Record<
        string,
        unknown
      >
    ).executionProfiles as Record<string, { providers: { claude: Record<string, unknown> } }>;
    unboundedReviewProfiles.review!.providers.claude.timeoutMs = 300_001;
    expect(() => parseNodeRuntimeConfig(unboundedReview, root)).toThrow(
      expect.objectContaining({ code: "invalid_config" }),
    );
    const downgradedReasoning = structuredClone(hosted);
    (
      (downgradedReasoning.remoteCommands as Record<string, unknown>).providerHost as Record<
        string,
        unknown
      >
    ).executionProfiles = {
      ...((
        (hosted.remoteCommands as Record<string, unknown>).providerHost as Record<string, unknown>
      ).executionProfiles as Record<string, unknown>),
      reasoning: {
        preferredProvider: "codex",
        providers: { codex: { model: "gpt-5.6-terra", reasoningEffort: "medium" } },
      },
    };
    expect(() => parseNodeRuntimeConfig(downgradedReasoning, root)).toThrow(
      expect.objectContaining({ code: "invalid_config" }),
    );
    const unregistered = structuredClone(hosted);
    (unregistered.remoteCommands as Record<string, unknown>).providerHost = {
      providers: ["codex"],
      roles: ["unregistered"],
      developerSkills: [],
    };
    expect(() =>
      createManagedProviderRemoteCommandPorts(parseNodeRuntimeConfig(unregistered, root)),
    ).toThrow(expect.objectContaining({ code: "invalid_config" }));
    await expect(
      openNodeRuntime(parseNodeRuntimeConfig(configured, root), {
        createTransport: () => ({
          registerProject: async () => ({}),
          sendEventBatch: async () => ({}),
        }),
      }),
    ).rejects.toMatchObject({ code: "invalid_config" });

    const duplicate = structuredClone(configured);
    (duplicate.remoteCommands as Record<string, unknown>).commandKeys = [
      { keyId: "key_command_runtime_01", publicKeyFile: "keys/one.pem" },
      { keyId: "key_command_runtime_01", publicKeyFile: "keys/two.pem" },
    ];
    expect(() => parseNodeRuntimeConfig(duplicate, root)).toThrow(
      expect.objectContaining({
        code: "invalid_config",
      }),
    );
    const invalidHost = structuredClone(hosted);
    (invalidHost.remoteCommands as Record<string, unknown>).providerHost = {
      providers: ["codex", "codex"],
      roles: ["developer"],
      developerSkills: [],
    };
    expect(() => parseNodeRuntimeConfig(invalidHost, root)).toThrow(
      expect.objectContaining({
        code: "invalid_config",
      }),
    );
    const detachedExecutable = structuredClone(hosted);
    (detachedExecutable.remoteCommands as Record<string, unknown>).providerHost = {
      providers: ["claude"],
      roles: ["developer"],
      developerSkills: [],
      executables: { codex: "/opt/lervo/bin/codex" },
    };
    expect(() => parseNodeRuntimeConfig(detachedExecutable, root)).toThrow(
      expect.objectContaining({ code: "invalid_config" }),
    );
    const relativeExecutable = structuredClone(hosted);
    (relativeExecutable.remoteCommands as Record<string, unknown>).providerHost = {
      providers: ["codex"],
      roles: ["developer"],
      developerSkills: [],
      executables: { codex: "bin/codex" },
    };
    expect(() => parseNodeRuntimeConfig(relativeExecutable, root)).toThrow(
      expect.objectContaining({ code: "invalid_config" }),
    );
    const invalidRoles = structuredClone(hosted);
    (invalidRoles.remoteCommands as Record<string, unknown>).providerHost = {
      providers: ["codex"],
      roles: ["developer", "developer"],
      developerSkills: [],
    };
    expect(() => parseNodeRuntimeConfig(invalidRoles, root)).toThrow(
      expect.objectContaining({
        code: "invalid_config",
      }),
    );
    const invalidSkills = structuredClone(hosted);
    (invalidSkills.remoteCommands as Record<string, unknown>).providerHost = {
      providers: ["codex"],
      roles: ["developer"],
      developerSkills: ["repository/testing", "repository/testing"],
    };
    expect(() => parseNodeRuntimeConfig(invalidSkills, root)).toThrow(
      expect.objectContaining({
        code: "invalid_config",
      }),
    );
    const detachedDeveloperSkills = structuredClone(hosted);
    (detachedDeveloperSkills.remoteCommands as Record<string, unknown>).providerHost = {
      providers: ["codex"],
      roles: ["maintainer"],
      developerSkills: ["repository/testing"],
    };
    expect(() =>
      createManagedProviderRemoteCommandPorts(
        parseNodeRuntimeConfig(detachedDeveloperSkills, root),
        {
          roleProfiles: [
            {
              ...createRemoteDeveloperRole(["repo.check"]),
              roleId: "maintainer",
            },
          ],
        },
      ),
    ).toThrow(expect.objectContaining({ code: "invalid_config" }));
  });
});
