import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { eventWriterTooOldMessages } from "@lervo/event-contract";
import { openProjectStorage } from "@lervo/project-storage";
import { afterEach, describe, expect, it } from "vitest";

import { runCli } from "../src/main.js";

const roots: string[] = [];

function io(cwd: string, stdout: string[] = [], stderr: string[] = [], stdin?: string) {
  return {
    cwd,
    ...(stdin === undefined ? {} : { stdin: async () => stdin }),
    stdout: (message: string) => stdout.push(message),
    stderr: (message: string) => stderr.push(message),
  };
}

async function activateEventWriterV2(root: string): Promise<void> {
  const evidenceOutput: string[] = [];
  expect(
    await runCli(
      ["event-contract", "evidence", "--root", root, "--json"],
      io(root, evidenceOutput),
    ),
  ).toBe(0);
  const evidence = evidenceOutput.join("");
  const planOutput: string[] = [];
  expect(
    await runCli(
      ["event-contract", "activate", "--stdin", "--root", root, "--json"],
      io(root, planOutput, [], evidence),
    ),
  ).toBe(0);
  const plan = JSON.parse(planOutput.join("")) as { planId: string };
  expect(
    await runCli(
      ["event-contract", "activate", "--stdin", "--apply", plan.planId, "--root", root, "--json"],
      io(root, [], [], evidence),
    ),
  ).toBe(0);
}

afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

describe("agent heartbeat on a writer too old for it", () => {
  it("is refused in its own words", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-agent-liveness-writer-"));
    roots.push(root);
    expect(await runCli(["init", "--root", root, "--name", "old-writer"], io(root))).toBe(0);
    const hired: string[] = [];
    const hire = ["agent", "hire", "--role", "developer", "--provider", "claude"];
    expect(await runCli([...hire, "--root", root, "--write", "--json"], io(root, hired))).toBe(0);
    const { agentId, revision } = JSON.parse(hired.join("")) as {
      agentId: string;
      revision: number;
    };
    const stderr: string[] = [];
    const heartbeat = ["agent", "heartbeat", "--agent", agentId, "--revision", String(revision)];
    expect(
      await runCli(
        [
          ...heartbeat,
          "--provider",
          "claude",
          "--session",
          "ses_private_runtime_01",
          "--write",
          "--root",
          root,
        ],
        io(root, [], stderr),
      ),
    ).toBe(1);
    expect(stderr.join("")).toContain(eventWriterTooOldMessages.rootAgentHeartbeat);
  });
});

describe("agent inspection of a child agent", () => {
  it("reports the root ancestor's liveness instead of refusing", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-agent-liveness-child-"));
    roots.push(root);
    expect(await runCli(["init", "--root", root, "--name", "agent-child"], io(root))).toBe(0);
    const hire = async (parent?: string) => {
      const output: string[] = [];
      expect(
        await runCli(
          [
            "agent",
            "hire",
            "--role",
            "developer",
            "--provider",
            "claude",
            ...(parent === undefined ? [] : ["--parent", parent]),
            "--root",
            root,
            "--write",
            "--json",
          ],
          io(root, output),
        ),
      ).toBe(0);
      return JSON.parse(output.join("")) as { agentId: string };
    };
    const parent = await hire();
    const child = await hire(parent.agentId);

    const output: string[] = [];
    expect(
      await runCli(
        ["agent", "inspect", "--agent", child.agentId, "--root", root, "--json"],
        io(root, output),
      ),
    ).toBe(0);
    const inspected = JSON.parse(output.join(""));
    expect(inspected.agent).toMatchObject({
      agentId: child.agentId,
      parentAgentId: parent.agentId,
    });
    expect(inspected.livenessAgentId).toBe(parent.agentId);
    expect(inspected.liveness).toMatchObject({ agentId: parent.agentId, status: "unobserved" });

    const text: string[] = [];
    await runCli(["agent", "inspect", "--agent", child.agentId, "--root", root], io(root, text));
    expect(text.join("")).toContain(`liveness (of root ${parent.agentId}) unobserved`);
  });
});

describe("root-agent liveness CLI", () => {
  it("records a privacy-bounded v2 heartbeat and projects it without changing authority", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-agent-liveness-"));
    roots.push(root);
    expect(await runCli(["init", "--root", root, "--name", "agent-liveness"], io(root))).toBe(0);
    await activateEventWriterV2(root);

    const hiredOutput: string[] = [];
    expect(
      await runCli(
        [
          "agent",
          "hire",
          "--role",
          "developer",
          "--provider",
          "codex",
          "--root",
          root,
          "--write",
          "--json",
        ],
        io(root, hiredOutput),
      ),
    ).toBe(0);
    const agent = JSON.parse(hiredOutput.join("")) as { agentId: string; revision: number };

    const beforeOutput: string[] = [];
    expect(
      await runCli(
        ["agent", "inspect", "--agent", agent.agentId, "--root", root, "--json"],
        io(root, beforeOutput),
      ),
    ).toBe(0);
    expect(JSON.parse(beforeOutput.join("")).liveness).toMatchObject({
      status: "unobserved",
      releasesAgentAuthority: false,
      provesManagedProcessHealth: false,
    });

    const heartbeatOutput: string[] = [];
    expect(
      await runCli(
        [
          "agent",
          "heartbeat",
          "--agent",
          agent.agentId,
          "--revision",
          String(agent.revision),
          "--provider",
          "codex",
          "--session",
          "ses_private_runtime_01",
          "--root",
          root,
          "--write",
          "--json",
        ],
        io(root, heartbeatOutput),
      ),
    ).toBe(0);
    const heartbeat = JSON.parse(heartbeatOutput.join(""));
    expect(heartbeat).toMatchObject({
      status: "recorded",
      observation: {
        agentId: agent.agentId,
        agentRevision: agent.revision,
        reportingProvider: "codex",
        providerSessionDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),
      },
    });
    expect(JSON.stringify(heartbeat)).not.toContain("ses_private_runtime_01");

    const storage = await openProjectStorage(root);
    try {
      const event = storage.events
        .list()
        .find((candidate) => candidate.type === "agent.liveness.observed");
      expect(event).toMatchObject({
        schemaVersion: 2,
        actor: { kind: "agent", provider: "codex" },
        payload: heartbeat.observation,
      });
      expect(JSON.stringify(event)).not.toContain("ses_private_runtime_01");
      const observedAt = new Date().toISOString();
      storage.events.append({
        eventId: "evt_process_observation_01",
        projectId: storage.manifest.projectId,
        runId: "run_process_observation_01",
        sessionId: "ses_process_observation_01",
        type: "provider.process.observed",
        occurredAt: observedAt,
        actor: { kind: "provider", provider: "claude" },
        schemaVersion: 2,
        policyVersion: `sha256:${"a".repeat(64)}`,
        payload: {
          adapterId: "claude-agent-sdk",
          providerSessionDigest: `sha256:${"b".repeat(64)}`,
          phase: "turn_terminal",
          status: "unobservable",
          evidence: "transport_state_unavailable",
          observedAt,
          releasesAgentAuthority: false,
          releasesAssignmentAuthority: false,
          provesWorkProgress: false,
        },
      });
    } finally {
      await storage.close();
    }

    const afterOutput: string[] = [];
    expect(
      await runCli(
        ["agent", "inspect", "--agent", agent.agentId, "--root", root, "--json"],
        io(root, afterOutput),
      ),
    ).toBe(0);
    expect(JSON.parse(afterOutput.join("")).liveness).toMatchObject({
      status: "recently_observed",
      releasesAgentAuthority: false,
      provesManagedProcessHealth: false,
    });
  });

  it("rejects a stale root revision without appending a liveness event", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-agent-liveness-stale-"));
    roots.push(root);
    expect(await runCli(["init", "--root", root, "--name", "agent-liveness"], io(root))).toBe(0);
    const hiredOutput: string[] = [];
    expect(
      await runCli(
        ["agent", "hire", "--role", "developer", "--root", root, "--write", "--json"],
        io(root, hiredOutput),
      ),
    ).toBe(0);
    const agent = JSON.parse(hiredOutput.join("")) as { agentId: string };
    const stderr: string[] = [];
    expect(
      await runCli(
        [
          "agent",
          "heartbeat",
          "--agent",
          agent.agentId,
          "--revision",
          "2",
          "--provider",
          "codex",
          "--session",
          "ses_private_runtime_01",
          "--root",
          root,
          "--write",
        ],
        io(root, [], stderr),
      ),
    ).toBe(1);
    expect(stderr.join("")).toContain("exact active agent revision");
    const storage = await openProjectStorage(root);
    try {
      expect(
        storage.events.list().filter((event) => event.type === "agent.liveness.observed"),
      ).toHaveLength(0);
    } finally {
      await storage.close();
    }
  });
});
