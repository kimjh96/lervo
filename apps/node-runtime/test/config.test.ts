import { chmod, writeFile } from "node:fs/promises";

import { afterEach, describe, expect, it } from "vitest";

import {
  hubConfigWarningLine,
  ignoredHubConfigFields,
  loadNodeRuntimeConfig,
  loadNodeRuntimeConfigSnapshot,
  parseNodeRuntimeConfig,
  omitRemovedConfigFields,
  removedConfigFields,
  discordConfigWarning,
  runNodeRuntimeCli,
} from "../src/index.js";
import {
  nodeRuntimeFixture,
  nodeRuntimeHubIdentityHash,
  nodeRuntimeToken,
  removeTemporaryRoots,
  retiredHubBaseUrl,
  temporaryRoot,
} from "./fixture.js";

afterEach(removeTemporaryRoots);

describe("Node runtime configuration", () => {
  it("loads strict owner-only config and resolves the repository root from that file", async () => {
    const root = await temporaryRoot();
    const fixture = await nodeRuntimeFixture(root);
    await expect(loadNodeRuntimeConfig(fixture.configPath)).resolves.toEqual({
      schemaVersion: 1,
      repositoryRoot: fixture.repositoryRoot,
    });

    if (process.platform !== "win32") {
      await chmod(fixture.configPath, 0o644);
      await expect(loadNodeRuntimeConfig(fixture.configPath)).rejects.toMatchObject({
        code: "unsafe_runtime_file",
      });
    }
  });

  it("rejects unknown fields and an unsupported schema version", async () => {
    const root = await temporaryRoot();
    const fixture = await nodeRuntimeFixture(root);
    expect(() => parseNodeRuntimeConfig({ ...fixture.value, extra: true }, root)).toThrow(
      expect.objectContaining({ code: "invalid_config" }),
    );
    expect(() => parseNodeRuntimeConfig({ ...fixture.value, schemaVersion: 2 }, root)).toThrow(
      expect.objectContaining({ code: "invalid_config" }),
    );
  });

  it("ignores every retired Hub field, even a broken one, with one warning that names no value (ADR-0694)", async () => {
    const root = await temporaryRoot();
    const fixture = await nodeRuntimeFixture(root, { legacyHub: true });
    const expected = parseNodeRuntimeConfig(
      { schemaVersion: 1, repositoryRoot: "repository" },
      root,
    );
    const shapes: Array<[Record<string, unknown>, string[]]> = [
      [fixture.value, ["hub", "sync"]],
      // A broken `hub` block, which the Hub-era parser refused, no longer stops the Node.
      [
        { ...fixture.value, hub: { baseUrl: "http://plaintext.invalid", extra: true } },
        ["hub", "sync"],
      ],
      [{ schemaVersion: 1, repositoryRoot: "repository", hub: null }, ["hub"]],
      [
        {
          ...fixture.value,
          remoteCommands: { nodeId: "node_runtime_control_01", trustFile: "secrets/trust.json" },
          workspaceCoordination: { mode: "hub_coordinated", nodeId: "nod_workspace_node_01" },
        },
        ["hub", "sync", "remoteCommands", "workspaceCoordination"],
      ],
    ];
    for (const [legacy, keys] of shapes) {
      expect(parseNodeRuntimeConfig(legacy, root)).toEqual(expected);
      expect(ignoredHubConfigFields(legacy).ignoredFields).toEqual(keys);
      await writeFile(fixture.configPath, JSON.stringify(legacy), { mode: 0o600 });
      const snapshot = await loadNodeRuntimeConfigSnapshot(fixture.configPath);
      expect(snapshot.config).toEqual(expected);
      expect(snapshot.ignoredFields).toEqual(keys);
      expect(snapshot.warnings).toEqual([hubConfigWarningLine(keys)]);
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
      expect(JSON.parse(line.slice("Lervo Node warning: ".length, line.indexOf("} ") + 1))).toEqual(
        { code: "node_config_hub_ignored", keys },
      );
      expect(line).toContain("The Hub is retired (ADR-0694)");
      // Names only: no address, identity, token, path, or Node identifier.
      for (const value of [
        retiredHubBaseUrl,
        "plaintext.invalid",
        nodeRuntimeHubIdentityHash,
        nodeRuntimeToken,
        "hub.token",
        "node_runtime_control_01",
        "nod_workspace_node_01",
        root,
        fixture.configPath,
      ])
        expect(line).not.toContain(value);
    }
    // A configuration without any retired field warns about nothing.
    expect(ignoredHubConfigFields({ schemaVersion: 1, repositoryRoot: "repository" })).toEqual({
      ignoredFields: [],
      warnings: [],
    });
  });

  it("parses fail-closed repository replica readiness bounds", async () => {
    const root = await temporaryRoot();
    const fixture = await nodeRuntimeFixture(root);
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
    const fixture = await nodeRuntimeFixture(root);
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
});
