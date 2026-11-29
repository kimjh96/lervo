import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createNodeCliConfigurationTransition } from "../lib/node-cli-configuration-transition.mjs";
import { planNodeConfigExecutableMigration } from "../../../apps/cli/src/node-config-executable-migration.ts";

const roots = [];
afterEach(async () =>
  Promise.all(roots.splice(0).map((p) => rm(p, { recursive: true, force: true }))),
);
const hash = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

async function fixture() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-cli-binding-"));
  roots.push(root);
  const config = resolve(root, "node.json");
  const configurationSource = resolve(root, "candidate.json");
  const executable = resolve(root, "new-cli");
  await writeFile(executable, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const before = {
    repositoryRoot: root,
    outcomeSupervision: {
      owner: "preserved",
      managedExecution: { cliBundle: resolve(root, "old-cli") },
    },
  };
  const after = structuredClone(before);
  after.outcomeSupervision.managedExecution.cliBundle = executable;
  await writeFile(config, JSON.stringify(before), { mode: 0o600 });
  await writeFile(configurationSource, JSON.stringify(after), { mode: 0o600 });
  let current = hash(await readFile(config));
  const admission = {
    replaceConfiguration: (expected, desired) => {
      if (expected !== current) return false;
      current = desired;
      return true;
    },
  };
  return {
    root,
    config,
    configurationSource,
    executable,
    before,
    after,
    admission,
    current: () => current,
  };
}

it("keeps exact original bytes, applies only CLI references, and restores both bytes and frozen binding", async () => {
  const f = await fixture();
  const original = await readFile(f.config);
  const transition = await createNodeCliConfigurationTransition(f, f.admission);
  expect(await readFile(f.config)).toEqual(original);
  await transition.apply();
  expect(JSON.parse(await readFile(f.config, "utf8"))).toEqual(f.after);
  expect(f.current()).toBe(hash(await readFile(f.config)));
  await transition.restore();
  expect(await readFile(f.config)).toEqual(original);
  expect(f.current()).toBe(hash(original));
  expect(JSON.parse(await readFile(`${f.config}.cli-transition.json`, "utf8")).state).toBe(
    "restored",
  );
});

it("rejects an unrelated managed execution change with a CLI reference", async () => {
  const f = await fixture();
  const after = structuredClone(f.before);
  after.outcomeSupervision.managedExecution.cliBundle = f.executable;
  after.outcomeSupervision.managedExecution.nodeExecutable = resolve(f.root, "new-node");
  await writeFile(f.configurationSource, JSON.stringify(after), { mode: 0o600 });
  await expect(createNodeCliConfigurationTransition(f, f.admission)).rejects.toMatchObject({
    code: "service_upgrade_unknown",
  });
  expect(JSON.parse(await readFile(f.config, "utf8"))).toEqual(f.before);
});

it("rejects new repository or supervision authority before configuration effects", async () => {
  const f = await fixture();
  await writeFile(
    f.configurationSource,
    JSON.stringify({ ...f.after, outcomeSupervision: { owner: "changed" } }),
  );
  await expect(createNodeCliConfigurationTransition(f, f.admission)).rejects.toMatchObject({
    code: "service_upgrade_unknown",
  });
  expect(JSON.parse(await readFile(f.config, "utf8"))).toEqual(f.before);
});

it("keeps every Discord field byte for byte through an executable migration (ADR-0673)", async () => {
  const f = await fixture();
  const home = resolve(f.root, "home");
  const removedCli = `${home}/.local/lib/lervo-cli/old-0.1.0/node_modules/@lervo/cli/dist/bin.js`;
  const before = {
    ...f.before,
    discordConversation: null,
    discordConversations: [
      {
        botTokenFile: "/secrets/discord.token",
        speaker: { kind: "webhook", webhooks: [{ channelId: "1", webhookId: "2" }] },
        administration: { webhookCredentialDirectory: "/secrets/discord-webhooks" },
        deliberation: { cliExecutable: removedCli },
      },
    ],
    outcomeSupervision: {
      ...f.before.outcomeSupervision,
      resultOrigin: { target: "old" },
      managedExecution: { cliBundle: removedCli },
    },
  };
  const content = JSON.stringify(before);
  const pointer = resolve(home, ".local/share/lervo/runtimes/cli/current");
  const plan = planNodeConfigExecutableMigration({
    content,
    cliPointerRoot: pointer,
    runningInstallRoot: `${home}/.local/lib/lervo-cli/new-0.2.0/node_modules/@lervo/cli`,
    nodeRuntimesDirectory: resolve(home, ".local/share/lervo/runtimes/node"),
    nodeRuntimePointerPresent: true,
  });
  expect(plan.status).toBe("migrate");
  const after = JSON.parse(plan.migratedContent);
  for (const key of ["discordConversation", "discordConversations"])
    expect(JSON.stringify(after[key])).toBe(JSON.stringify(before[key]));
  expect(after.outcomeSupervision.resultOrigin).toEqual(before.outcomeSupervision.resultOrigin);
  // The candidate's CLI path must resolve to an owned file for the transition to accept it.
  await mkdir(resolve(pointer, "dist"), { recursive: true });
  await writeFile(resolve(pointer, "dist/bin.js"), "#!/bin/sh\n", { mode: 0o700 });
  await writeFile(f.config, content, { mode: 0o600 });
  await writeFile(f.configurationSource, plan.migratedContent, { mode: 0o600 });
  const original = await readFile(f.config);
  const transition = await createNodeCliConfigurationTransition(f, {
    replaceConfiguration: () => true,
  });
  await transition.apply();
  expect(JSON.parse(await readFile(f.config, "utf8"))).toEqual(after);
  await transition.restore();
  expect(await readFile(f.config)).toEqual(original);
});

it("rejects a candidate that deletes a Discord field (ADR-0673)", async () => {
  const f = await fixture();
  const before = { ...f.before, discordConversation: { integrationId: "itg_old" } };
  await writeFile(f.config, JSON.stringify(before), { mode: 0o600 });
  await writeFile(f.configurationSource, JSON.stringify(f.after), { mode: 0o600 });
  await expect(createNodeCliConfigurationTransition(f, f.admission)).rejects.toMatchObject({
    code: "service_upgrade_unknown",
  });
  expect(JSON.parse(await readFile(f.config, "utf8"))).toEqual(before);
});

it("retains interrupted binding replacement and refuses a replay", async () => {
  const f = await fixture();
  const transition = await createNodeCliConfigurationTransition(f, {
    replaceConfiguration: () => false,
  });
  await expect(transition.apply()).rejects.toMatchObject({ code: "service_upgrade_unknown" });
  expect(JSON.parse(await readFile(`${f.config}.cli-transition.json`, "utf8")).state).toBe(
    "applying",
  );
  await expect(createNodeCliConfigurationTransition(f, f.admission)).rejects.toMatchObject({
    code: "service_upgrade_unknown",
  });
  expect(JSON.parse(await readFile(f.config, "utf8"))).toEqual(f.after);
});

it("fails closed on source drift and unsafe candidate permissions", async () => {
  const f = await fixture();
  await chmod(f.configurationSource, 0o644);
  await expect(createNodeCliConfigurationTransition(f, f.admission)).rejects.toMatchObject({
    code: "service_upgrade_unknown",
  });
  await chmod(f.configurationSource, 0o600);
  const transition = await createNodeCliConfigurationTransition(f, f.admission);
  await writeFile(f.config, JSON.stringify({ ...f.before, userOwned: "new value" }));
  await expect(transition.apply()).rejects.toMatchObject({ code: "service_upgrade_unknown" });
  expect(JSON.parse(await readFile(f.config, "utf8")).userOwned).toBe("new value");
});
