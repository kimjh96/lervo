import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  createConversationInboundEvent,
  hashConversationSourceEventKey,
} from "@lervo/conversation-contract";
import { openProjectStorage } from "@lervo/project-storage";

import { createLoginFixture } from "../../../packages/adapter-contract/test/login.fixture.js";
import type { NodeRuntimeComponentHealth } from "../src/health-contract.js";
import { openNodeOutcomeSupervisionRuntime } from "../src/outcome-supervision-runtime.js";
import { admitSupervisionRequest } from "../src/supervision-request-intake.js";
import { openNodeSupervisionService } from "../src/supervision-startup.js";
import { supervisionFixture } from "./supervision.fixture.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const hash = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
const requestText = "Complete the current bounded goal.";

type Fixture = Awaited<ReturnType<typeof supervisionFixture>>;

/** Stores the bound request exactly as an earlier release did for each source. */
async function admit(f: Fixture, source: "local" | "discord"): Promise<void> {
  if (source === "local") {
    await admitSupervisionRequest({
      repositoryRoot: f.root,
      binding: f.binding,
      request: {
        source: "local",
        sourceId: "request-1",
        requesterId: "local_process_owner",
        request: requestText,
        contentHash: hash(requestText),
      },
    });
    return;
  }
  const target = {
    integrationId: "itg_surfacegate",
    projectId: f.owner.projectId,
    conversationId: "cnv_surfacegate",
    threadId: null,
  };
  const ingress = createConversationInboundEvent({
    kind: "message.created",
    actor: { kind: "human", participantId: "ptc_requester01", roleId: null },
    target,
    content: {
      artifactId: `art_${hash(requestText).slice(7)}`,
      contentHash: hash(requestText),
      byteCount: Buffer.byteLength(requestText),
      mediaType: "text/plain; charset=utf-8",
    },
    sourceEventKeyHash: hashConversationSourceEventKey("surface-gate-request"),
    occurredAt: "2026-11-20T05:37:09.720Z",
    replyToEventId: null,
    signalCode: null,
    mentions: { participantIds: [], roleIds: [] },
    automationDepth: 0,
  });
  await admitSupervisionRequest({
    repositoryRoot: f.root,
    binding: f.binding,
    request: {
      source: "discord",
      sourceId: ingress.eventId,
      requesterId: "ptc_requester01:human",
      request: requestText,
      contentHash: hash(requestText),
      origin: {
        sourceEventId: ingress.eventId,
        policyId: `cpp_${"4".repeat(64)}`,
        target,
        actor: { kind: "agent", participantId: "ptc_supervisionowner", roleId: f.owner.roleId },
      },
    },
  });
}

const decisionTypes = [
  "work.supervision.decision.recorded",
  "work.supervision.decision.superseded",
  "work.supervision.effect.observed",
];

async function decisionEvents(f: Fixture): Promise<number> {
  const storage = await openProjectStorage(f.root);
  try {
    return storage.events.list().filter((event) => decisionTypes.includes(event.type)).length;
  } finally {
    await storage.close();
  }
}

it.each(["discord", "local"] as const)(
  "holds a stored %s request before reasoning only when its surface was removed (ADR-0673)",
  async (source) => {
    const f = await supervisionFixture(roots, undefined, "developer", ["allocate_existing"]);
    await admit(f, source);
    const before = await decisionEvents(f);
    let proposals = 0;
    let executions = 0;
    const runtime = await openNodeOutcomeSupervisionRuntime({
      repositoryRoot: f.root,
      binding: f.binding,
      requireBoundRequest: true,
      ports: {
        now: f.ports.now,
        recordAttention: f.ports.recordAttention,
        propose: async () => {
          proposals++;
          return null;
        },
        execute: async () => {
          executions++;
          throw new Error("No effect runs in this test.");
        },
        inspectEffect: async () => {
          throw new Error("No effect receipt exists in this test.");
        },
      },
    });
    try {
      for (let cycle = 0; cycle < 3; cycle++) {
        if (source === "discord")
          await expect(runtime.runCycle()).rejects.toMatchObject({
            code: "supervision_request_surface_removed",
          });
        else await runtime.runCycle();
      }
    } finally {
      await runtime.close();
    }
    expect(executions).toBe(0);
    if (source === "discord") {
      expect(proposals).toBe(0);
      expect(await decisionEvents(f)).toBe(before);
    } else {
      expect(proposals).toBeGreaterThan(0);
    }
  },
);

it("reports a held binding once as dormant request_surface_removed (ADR-0673)", async () => {
  const f = await supervisionFixture(roots, undefined, "developer", ["allocate_existing"]);
  await admit(f, "discord");
  const login = await createLoginFixture(roots);
  const health: NodeRuntimeComponentHealth[] = [];
  const lines: string[] = [];
  const service = await openNodeSupervisionService({
    repositoryRoot: f.root,
    configuration: {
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
      ownerReasoning: { provider: "codex", reservedTokens: 100 },
      managedExecution: {
        nodeExecutable: process.execPath,
        cliBundle: resolve("apps/cli/dist/bin.js"),
      },
    },
    observeHealth: async (observation) => {
      health.push(observation);
    },
    log: (line) => lines.push(line),
  });
  try {
    service.start();
    await vi.waitFor(
      () =>
        expect(health).toContainEqual({ status: "dormant", reasonCode: "request_surface_removed" }),
      { timeout: 20_000 },
    );
  } finally {
    await service.close();
  }
  expect(health.some((observation) => observation.status === "unavailable")).toBe(false);
  expect(lines.filter((line) => line.includes("supervision_request_surface_removed"))).toEqual([
    `Lervo supervision held (supervision_request_surface_removed): ${f.binding.supervisionId} makes no reasoning turn and no effect until a local request replaces it.`,
  ]);
  const storage = await openProjectStorage(f.root);
  try {
    expect(storage.events.list().filter((event) => event.type === "adapter.started")).toHaveLength(
      0,
    );
  } finally {
    await storage.close();
  }
});
