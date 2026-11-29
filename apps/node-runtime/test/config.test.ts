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
  removedConfigFields,
  discordConfigWarning,
  runNodeRuntimeCli,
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

  it("starts every Discord shape with one warning that holds no secret", async () => {
    const root = await temporaryRoot();
    const fixture = await nodeRuntimeFixture(root, await availablePort());
    const secrets = {
      token: "SECRET-BOT-TOKEN-0123456789",
      webhookUrl: "https://discord.com/api/webhooks/445566778899/SECRET-WEBHOOK-TOKEN",
      guild: "998877665544332211",
      channel: "112233445566778899",
      webhook: "445566778899001122",
    };
    const tokenFile = `${root}/discord-bot.token`;
    await writeFile(tokenFile, `${secrets.token}\n`, { mode: 0o600 });
    const deployment = (extra: Record<string, unknown> = {}) => ({
      botTokenFile: tokenFile,
      allowedGuildIds: [secrets.guild],
      conversations: [{ tenantKey: secrets.guild, conversationKey: secrets.channel }],
      ...extra,
    });
    const webhookSpeaker = {
      speaker: {
        kind: "webhook",
        webhooks: [
          { channelId: secrets.channel, webhookId: secrets.webhook, url: secrets.webhookUrl },
        ],
      },
      administration: { webhookCredentialDirectory: `${root}/discord-webhooks` },
    };
    const shapes: Array<[Record<string, unknown>, string[], number]> = [
      [{ discordConversation: deployment() }, ["discordConversation"], 0],
      // Three WSL configurations hold an explicit null; a null value still counts as set.
      [{ discordConversation: null }, ["discordConversation"], 0],
      [{ discordConversations: [deployment(), deployment()] }, ["discordConversations"], 2],
      [
        { discordConversation: deployment(webhookSpeaker) },
        ["discordConversation", "speaker.webhooks", "administration.webhookCredentialDirectory"],
        0,
      ],
      [
        { discordConversations: [deployment(webhookSpeaker)] },
        ["discordConversations", "speaker.webhooks", "administration.webhookCredentialDirectory"],
        1,
      ],
    ];
    const expected = parseNodeRuntimeConfig(fixture.value, root);
    for (const [fields, keys, entryCount] of shapes) {
      const legacy = { ...fixture.value, ...fields };
      expect(parseNodeRuntimeConfig(legacy, root)).toEqual(expected);
      await writeFile(fixture.configPath, JSON.stringify(legacy), { mode: 0o600 });
      expect((await loadNodeRuntimeConfigSnapshot(fixture.configPath)).config).toEqual(expected);
      const stdout: string[] = [];
      const stderr: string[] = [];
      await expect(
        runNodeRuntimeCli(["--check-config", fixture.configPath], {
          cwd: root,
          stdout: (message) => stdout.push(message),
          stderr: (message) => stderr.push(message),
        }),
      ).resolves.toBe(0);
      expect(stdout).toEqual(["Lervo Node configuration preflight passed.\n"]);
      expect(stderr).toHaveLength(1);
      const line = stderr[0]!;
      expect(line).toMatch(
        /^Lervo Node warning: \{.*\} These fields are ignored and have no effect\. Remove them only while the Node is stopped\. Cleaning up the token files is the operator's choice\.\n$/u,
      );
      expect(line).not.toContain("lervo upgrade");
      expect(JSON.parse(line.slice("Lervo Node warning: ".length, line.indexOf("} ") + 1))).toEqual(
        {
          code: "node_config_discord_ignored",
          keys,
          entryCount,
        },
      );
      const output = [...stdout, ...stderr].join("");
      for (const secret of Object.values(secrets)) expect(output).not.toContain(secret);
      expect(output).not.toContain(tokenFile);
      // The warning names no path: neither the configuration file nor its directory.
      expect(stderr.join("")).not.toContain(fixture.configPath);
      expect(stderr.join("")).not.toContain(root);
    }
  });

  it("ignores a Discord result origin and names it in the warning", () => {
    const origin = { outcomeSupervision: { resultOrigin: { target: "secret-channel" }, kept: 1 } };
    expect(removedConfigFields(origin)).toEqual(["outcomeSupervision.resultOrigin"]);
    expect(omitRemovedConfigFields(origin)).toEqual({ outcomeSupervision: { kept: 1 } });
    expect(discordConfigWarning(origin)).toEqual({
      code: "node_config_discord_ignored",
      keys: ["outcomeSupervision.resultOrigin"],
      entryCount: 0,
    });
    expect(discordConfigWarning({ schemaVersion: 1 })).toBeNull();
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
