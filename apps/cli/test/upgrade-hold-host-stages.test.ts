import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { relative, resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { nodeRuntimesDirectory, pointCurrentNodeRuntime } from "../src/node-runtime-pointer.js";
import { withIsolatedUpgradeHost } from "./upgrade-host-isolation.js";

// The two service stages reach the host's service manager; their ports are observed here instead.
const ports = vi.hoisted(() => ({
  inspectHost: vi.fn(),
  applyHost: vi.fn(),
  inspectReplica: vi.fn(),
  applyReplica: vi.fn(),
}));
vi.mock("../src/knowledge-host-service.js", async (original) => ({
  ...(await original<typeof import("../src/knowledge-host-service.js")>()),
  inspectHostResidentService: ports.inspectHost,
  applyHostResidentService: ports.applyHost,
}));
vi.mock("../src/repository-replica-service.js", async (original) => ({
  ...(await original<typeof import("../src/repository-replica-service.js")>()),
  inspectRepositoryReplicaService: ports.inspectReplica,
  applyRepositoryReplicaService: ports.applyReplica,
}));

const { runCli: runUnisolatedCli } = await import("../src/main.js");
const runCli = withIsolatedUpgradeHost(runUnisolatedCli);

const directories: string[] = [];
const previousUserState = process.env.LERVO_USER_STATE_DIRECTORY;
afterEach(async () => {
  for (const port of Object.values(ports)) port.mockReset();
  if (previousUserState === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = previousUserState;
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function temporary(prefix: string): Promise<string> {
  const directory = await realpath(await mkdtemp(resolve(tmpdir(), prefix)));
  directories.push(directory);
  return directory;
}

function io(root: string, stdout: string[], stderr: string[]) {
  return {
    cwd: root,
    stdout: (message: string) => stdout.push(message),
    stderr: (message: string) => stderr.push(message),
  };
}

/**
 * Every repository file below `root` with its content digest. `.git` is Git's, and the ignored
 * `.lervo/state/` holds host-private observations that each plan of this repository rewrites, such
 * as the knowledge scan's deferral count; ADR-0561 keeps planning a held repository.
 */
async function snapshot(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== ".git" && relative(root, path) !== ".lervo/state") await walk(path);
      } else
        files[relative(root, path)] = createHash("sha256")
          .update(await readFile(path))
          .digest("hex");
    }
  };
  await walk(root);
  return files;
}

const runtimeName = (index: number) => index.toString(16).padStart(16, "0");
const launcherText = (payload: string) => `#!/bin/sh\nexec '/node' '${payload}' "$@"\n`;
const launcher = (root: string, index: number) =>
  resolve(root, runtimeName(index), `lervo-node-launcher-${runtimeName(index).slice(0, 12)}`);

/**
 * A host whose Node runtimes are `current` (1), the runtime the held repository's Node service
 * runs (2), one unused older runtime (3), and the newest unused one, which retention keeps (4).
 */
async function hostWithHeldNode(home: string, repositoryRoot: string) {
  const platform = process.platform as "darwin" | "linux";
  const runtimes = nodeRuntimesDirectory(home, platform);
  for (const index of [1, 2, 3, 4]) {
    const directory = resolve(runtimes, runtimeName(index));
    await mkdir(directory, { recursive: true });
    const payload = resolve(directory, "node-runtime.js");
    await writeFile(payload, "export {};\n");
    await writeFile(launcher(runtimes, index), launcherText(payload));
    // Older than the materialization grace, so only references and recency protect a runtime.
    await utimes(directory, new Date(index * 1000), new Date(index * 1000));
  }
  await pointCurrentNodeRuntime({
    runtimeDirectory: runtimeName(1),
    homeDirectory: home,
    platform,
  });
  const config = resolve(home, ".config/lervo/nodes/held.json");
  await mkdir(resolve(config, ".."), { recursive: true });
  await writeFile(config, `${JSON.stringify({ repositoryRoot, cli: launcher(runtimes, 2) })}\n`);
  const services =
    platform === "darwin"
      ? resolve(home, "Library/LaunchAgents")
      : resolve(home, ".config/systemd/user");
  await mkdir(services, { recursive: true });
  const service = resolve(
    services,
    platform === "darwin" ? "com.lervo.node.held.plist" : "lervo-node-held.service",
  );
  await writeFile(
    service,
    platform === "darwin"
      ? `<key>ProgramArguments</key><array><string>${launcher(runtimes, 2)}</string><string>--config</string><string>${config}</string></array>\n`
      : `ExecStart="${launcher(runtimes, 2)}" --config "${config}"\n`,
  );
  return { runtimes, service, config };
}

const hostService = {
  disposition: "safe_apply",
  reason: "host_service_outdated",
  manager: "launchd",
  serviceIdentity: "com.lervo.knowledge.host",
  action: "upgrade",
  definitionHash: `sha256:${"a".repeat(64)}`,
  installedDefinitionHash: `sha256:${"c".repeat(64)}`,
  configAction: "none",
  configHash: `sha256:${"b".repeat(64)}`,
  servedRepositoryCount: 1,
  nodeServedRepositoryCount: 1,
  unmanagedResidentRunning: false,
  blockers: [],
};

const replicaService = {
  disposition: "safe_apply",
  reason: "replica_service_outdated",
  runtime: runtimeName(1),
  pointerAction: "none",
  manager: "launchd",
  serviceIdentity: "com.lervo.repository-replica",
  action: "upgrade",
  definitionHash: `sha256:${"d".repeat(64)}`,
  installedDefinitionHash: `sha256:${"e".repeat(64)}`,
  configMigration: "none",
  migratedConfigHash: null,
  peerRuntimeOverride: false,
  peerLauncher: null,
  blockers: [],
};

describe("host stages under a repository hold (ADR-0561)", () => {
  it.skipIf(process.platform !== "darwin" && process.platform !== "linux")(
    "apply as labeled host stages without touching the held repository, its Node service, or the runtime it runs",
    async () => {
      process.env.LERVO_USER_STATE_DIRECTORY = await temporary("lervo-hold-host-user-state-");
      const root = await temporary("lervo-hold-host-repository-");
      const home = await temporary("lervo-hold-host-home-");
      const errors: string[] = [];
      await writeFile(resolve(root, "main.ts"), "export const value = true;\n");
      expect(
        await runCli(["init", "--minimal", "--name", "held-host-fixture"], io(root, [], errors)),
        errors.join(""),
      ).toBe(0);
      expect(
        await runCli(
          ["repository", "hold", "--root", root, "--reason", "later"],
          io(root, [], errors),
        ),
        errors.join(""),
      ).toBe(0);
      const node = await hostWithHeldNode(home, root);
      ports.inspectHost.mockResolvedValue(hostService);
      ports.applyHost.mockResolvedValue({ change: "upgraded", configCreated: false });
      ports.inspectReplica.mockResolvedValue(replicaService);
      ports.applyReplica.mockResolvedValue({
        pointerAction: "none",
        configMigration: "none",
        serviceChange: "upgraded",
      });
      const overrides = {
        upgradeHost: { homeDirectory: home, processCommands: async () => "" },
        knowledgeCycleAdmission: {
          directory: mkdtempSync(resolve(tmpdir(), "lervo-hold-host-admission-")),
        },
      };
      directories.push(overrides.knowledgeCycleAdmission.directory);

      const planned: string[] = [];
      await runCli(["upgrade"], io(root, planned, errors), overrides);
      const planText = planned.join("");
      expect(planText).toContain("the host stages below still apply");
      expect(planText).toMatch(
        /\nhost stages \(a repository hold does not hold them;[^\n]*\n {2}runtime retention: safe_apply/u,
      );
      expect(planText).toContain(`    remove runtime ${runtimeName(3)}`);
      expect(planText).not.toContain(`remove runtime ${runtimeName(2)}`);

      const repositoryBefore = await snapshot(root);
      const serviceBefore = await readFile(node.service);
      const configBefore = await readFile(node.config);
      const applied: string[] = [];
      await runCli(["upgrade", "--apply"], io(root, applied, errors), overrides);
      const receipt = applied.join("");

      // Every host stage applied, and the receipt names them apart from the repository stages.
      expect(receipt).toContain("\napplied: none\n");
      expect(receipt).toContain(
        "\napplied host stages: host_service, replica_service, runtime_retention\n",
      );
      await expect(readdir(resolve(node.runtimes, runtimeName(3)))).rejects.toMatchObject({
        code: "ENOENT",
      });

      // None of them reached the held repository, its Node service, or the runtime that Node runs.
      expect(await snapshot(root)).toEqual(repositoryBefore);
      expect(await readFile(node.service)).toEqual(serviceBefore);
      expect(await readFile(node.config)).toEqual(configBefore);
      expect(await readFile(launcher(node.runtimes, 2), "utf8")).toBe(
        launcherText(resolve(node.runtimes, runtimeName(2), "node-runtime.js")),
      );
      for (const call of [...ports.applyHost.mock.calls, ...ports.applyReplica.mock.calls])
        expect(JSON.stringify(call)).not.toContain(root);
    },
    120_000,
  );
});
