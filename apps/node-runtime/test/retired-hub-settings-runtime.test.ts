import { EventEmitter, once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { createEventReaderCapabilities } from "@lervo/event-contract";
import {
  applyEventWriterActivationPlan,
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  planEventWriterActivation,
} from "@lervo/project";
import { canonicalJson, sha256 } from "@lervo/repository-knowledge";
import {
  CONVERGENCE_OWNER_HOST_PATH,
  readConvergenceContinuityState,
  sealConvergenceContinuityPolicy,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, expect, it, vi } from "vitest";

import { runNodeRuntimeCli } from "../src/index.js";

const DAY = 24 * 60 * 60_000;
const directories: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function ownerOnlyFile(path: string, value: unknown): Promise<void> {
  await mkdir(resolve(path, ".."), { recursive: true, mode: 0o700 });
  await writeFile(path, typeof value === "string" ? value : JSON.stringify(value), {
    mode: 0o600,
  });
}

/** The ADR-0469 host policy that lets this repository's resident start without a delegation. */
function continuityPolicy() {
  const ceilings = {
    maximumStages: 8,
    maximumDocuments: 8,
    maximumSourceBytes: 1_048_576,
    maximumProviderCalls: 8,
  };
  return sealConvergenceContinuityPolicy({
    schemaVersion: 1,
    state: "active",
    authority: { kind: "owner_instruction", reference: "ADR-0469" },
    issuedAt: new Date(Date.now() - DAY).toISOString(),
    horizonAt: new Date(Date.now() + 300 * DAY).toISOString(),
    renewal: { termDays: 30, windowHours: 48, attentionLeadHours: 72 },
    seeding: { fromPeer: true, fromTemplate: true },
    limits: { providers: ["codex"], resourceCeilings: ceilings },
    template: {
      parentRoleId: "developer",
      roleIds: {
        generator: "developer",
        reviewer: "developer",
        writer: "developer",
        integrator: "developer",
      },
      canonicalRoots: ["docs"],
      normalizationRoots: ["docs"],
      providers: ["codex"],
      integrationRef: "refs/heads/lervo/knowledge-integration",
      resourceCeilings: ceilings,
      verificationSuite: "repository_default",
    },
  });
}

async function until(check: () => Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in time.");
    await new Promise((settle) => setTimeout(settle, 50));
  }
}

// ADR-0694 proof P3: every Hub setting an earlier release could have left points at a server
// this test runs, while the Node and its knowledge resident run; the server must get nothing.
it("sends nothing to an old Hub while the Node and its knowledge resident run (ADR-0694)", async () => {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    response.writeHead(503).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const root = await mkdtemp(resolve(tmpdir(), "lervo-node-retired-hub-"));
  directories.push(root);
  const state = resolve(root, "state");
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", state);
  // No provider, gh or git can start, so the resident never leaves this host either.
  vi.stubEnv("PATH", resolve(root, "no-tools"));
  try {
    const repositoryRoot = resolve(root, "repository");
    await mkdir(repositoryRoot);
    await applyInitPlan(await createInitPlan({ root: repositoryRoot }));
    const { projectId } = await loadProjectManifest(repositoryRoot);
    // A resident runs in process only once the writer reaches schema 4 (ADR-0470).
    const evidence = {
      schemaVersion: 1 as const,
      projectId,
      observedAt: new Date().toISOString(),
      readers: [
        {
          readerId: "reader_retiredhub",
          readerKind: "local" as const,
          peerIdentityHash: null,
          capabilities: createEventReaderCapabilities(),
        },
      ],
    };
    const writer = await planEventWriterActivation({
      repositoryRoot,
      evidence,
      targetEventSchemaVersion: 6,
    });
    await applyEventWriterActivationPlan({
      plan: writer,
      approval: writer.planId,
      currentEvidence: evidence,
    });
    const token = resolve(root, "hub.token");
    await ownerOnlyFile(token, "retired-hub-token\n");
    const hub = {
      baseUrl,
      bearerTokenFile: token,
      destinationId: "hub:retired",
      hubIdentityHash: `sha256:${"a".repeat(64)}`,
    };
    await ownerOnlyFile(resolve(state, "knowledge-continuity-policy.json"), continuityPolicy());
    // The per-project Node material of an earlier release.
    const nodeMaterial = resolve(state, "nodes", projectId);
    await ownerOnlyFile(resolve(nodeMaterial, "config.json"), { schemaVersion: 1, hub });
    await ownerOnlyFile(resolve(nodeMaterial, "secrets", "hub-sync.token"), "retired-hub-token\n");
    // A Hub-mode owner configuration Lervo derived, with the marker it wrote beside it.
    const ownerHost = {
      schemaVersion: 1,
      hostId: `hst_${"5".repeat(32)}`,
      hostLabel: "mac",
      coordination: { mode: "hub", hub },
    };
    await ownerOnlyFile(resolve(repositoryRoot, CONVERGENCE_OWNER_HOST_PATH), ownerHost);
    await ownerOnlyFile(
      resolve(repositoryRoot, ".lervo/state/knowledge/convergence-owner-host-derivation.json"),
      {
        schemaVersion: 1,
        configHash: sha256(canonicalJson(ownerHost)),
        source: "node_runtime",
        derivedAt: "2026-10-01T00:00:00.000Z",
        publicationProbedAt: null,
      },
    );
    const configPath = resolve(root, "node-runtime.json");
    await ownerOnlyFile(configPath, {
      schemaVersion: 1,
      repositoryRoot,
      hub,
      sync: { workerId: "node:retired", idlePollIntervalMs: 100, retryDelayMs: 100 },
      remoteCommands: { nodeId: "node_retired_device_01", trustFile: token },
      workspaceCoordination: { mode: "hub_coordinated", nodeId: "nod_retired_node_01" },
    });

    const signals = new EventEmitter();
    const stderr: string[] = [];
    const running = runNodeRuntimeCli(["--config", configPath], {
      cwd: root,
      signals,
      stdout: () => undefined,
      stderr: (message) => stderr.push(message),
    });
    const ownerHostPath = resolve(repositoryRoot, CONVERGENCE_OWNER_HOST_PATH);
    // The resident's first continuity turn turns the file standalone and reports the old files.
    await until(async () => {
      const continuity = await readConvergenceContinuityState(repositoryRoot);
      return (
        continuity?.findings.some((finding) => finding.code === "hub_settings_unused") === true
      );
    }, 20_000);
    signals.emit("SIGTERM");
    expect(await running).toBe(0);

    expect(requests).toEqual([]);
    expect(JSON.parse(await readFile(ownerHostPath, "utf8"))).toMatchObject({
      hostId: ownerHost.hostId,
      coordination: { mode: "standalone" },
    });
    const warning = stderr.find((line) => line.includes("node_config_hub_ignored"));
    expect(warning).toBeDefined();
    const keys = (
      JSON.parse(warning!.slice(warning!.indexOf("{"), warning!.indexOf("}") + 1)) as {
        keys: string[];
      }
    ).keys;
    expect([...keys].sort()).toEqual(["hub", "remoteCommands", "sync", "workspaceCoordination"]);
    for (const value of [baseUrl, token, projectId, hub.hubIdentityHash])
      expect(stderr.join("")).not.toContain(value);
  } finally {
    server.close();
  }
}, 30_000);
