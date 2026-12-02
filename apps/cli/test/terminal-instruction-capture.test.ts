import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";

import {
  applyKnowledgeInstructionBridgePlan,
  applyKnowledgeMigrationPlan,
  applyTerminalIntegrationPlan,
  createDurableInstructionCandidate,
  createDurableInstructionPlan,
  createKnowledgeInstructionBridgePlan,
  createKnowledgeMigrationPlan,
  createTerminalIntegrationPlan,
  durableInstructionCatalogDigest,
  sha256,
  storeDurableInstructionCandidate,
  type GroundedDurableInstruction,
} from "@lervo/repository-knowledge";
import {
  findOwnerTurns,
  listQueuedInstructionCaptures,
  readHeldCaptures,
} from "@lervo/repository-knowledge-runtime";
import { openProjectStorage } from "@lervo/project-storage";
import { afterEach, describe, expect, it } from "vitest";

import { applyStoredInstructionCandidates } from "../src/durable-instruction-auto-apply.js";
import { inspectInstructionCatalog } from "../src/instruction-catalog.js";
import {
  instructionCaptureAttentionItems,
  readInstructionCaptureAttention,
} from "../src/instruction-capture-attention.js";
import { runCli } from "../src/main.js";
import { prefetchRepositoryHealth } from "../src/repository-health-prefetch.js";
import { queueTerminalOwnerTurn } from "../src/terminal-instruction-capture.js";

const roots: string[] = [];
const runtimeContent = "#!/usr/bin/env node\nprocess.stdout.write('{}\\n');\n";
const quiet = (root: string) => ({ cwd: root, stdout: () => undefined, stderr: () => undefined });

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-instruction-capture-"));
  roots.push(root);
  await writeFile(
    resolve(root, "AGENTS.md"),
    "# Agent instructions\n\nUse repository knowledge.\n",
  );
  expect(await runCli(["init"], quiet(root))).toBe(0);
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" }),
    new Date(),
    () => undefined,
  );
  const bridge = await createKnowledgeInstructionBridgePlan({
    repositoryRoot: root,
    provider: "claude",
  });
  await applyKnowledgeInstructionBridgePlan({
    plan: bridge,
    approvedOperationId: bridge.operationId,
    approvedHash: bridge.approvalHash,
    now: new Date(),
    recordApplied: () => undefined,
  });
  const terminal = await createTerminalIntegrationPlan(root, runtimeContent);
  await applyTerminalIntegrationPlan({
    plan: terminal,
    runtimeContent,
    now: new Date(),
    recordApplied: () => undefined,
  });
  const refreshed = await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" });
  if (refreshed.operations.some((item) => item.action !== "unchanged"))
    await applyKnowledgeMigrationPlan(refreshed, new Date(), () => undefined);
  return root;
}

async function hook(
  root: string,
  provider: "claude" | "codex",
  input: Record<string, unknown>,
): Promise<string> {
  const messages: string[] = [];
  expect(
    await runCli(["terminal", "hook", "--provider", provider, "--contract", "2"], {
      ...quiet(root),
      stdout: (message) => messages.push(message),
      stdin: async () => JSON.stringify(input),
    }),
  ).toBe(0);
  return messages.join("");
}

function promptContext(output: string): string {
  return (JSON.parse(output) as { hookSpecificOutput: { additionalContext: string } })
    .hookSpecificOutput.additionalContext;
}

const ownerRule = "앞으로 Mac과 WSL 충돌을 한쪽 호스트로 제한해서 해결하지 마.";
const agentReply = "I resolved the conflict by disabling the WSL worker.";
const implicitCorrection = "That's not it. Don't do that again.";

describe("terminal owner-turn capture (ADR-0467)", () => {
  it("queues owner prompts with the preceding agent reply and keeps both out of events", async () => {
    const root = await repository();
    await hook(root, "claude", {
      hook_event_name: "UserPromptSubmit",
      session_id: "capture-session",
      turn_id: "turn-1",
      prompt: ownerRule,
    });
    await hook(root, "claude", {
      hook_event_name: "Stop",
      session_id: "capture-session",
      turn_id: "turn-1",
      last_assistant_message: agentReply,
    });
    await hook(root, "claude", {
      hook_event_name: "UserPromptSubmit",
      session_id: "capture-session",
      turn_id: "turn-2",
      prompt: implicitCorrection,
    });
    const queued = await listQueuedInstructionCaptures(root);
    expect(queued.map((capture) => [capture.ownerTurn, capture.precedingAgentTurn])).toEqual([
      [ownerRule, null],
      [implicitCorrection, agentReply],
    ]);
    expect(queued.every((capture) => capture.source === "terminal_prompt")).toBe(true);
    const storage = await openProjectStorage(root);
    try {
      const events = JSON.stringify(storage.events.list({ limit: 1_000 }));
      expect(events).not.toContain(ownerRule);
      expect(events).not.toContain(implicitCorrection);
      expect(events).not.toContain(agentReply);
    } finally {
      await storage.close();
    }
  });

  it("queues within the ADR-0451 hook budget without any provider call", async () => {
    const root = await repository();
    const durations: number[] = [];
    // The bound is on the 95th percentile. With 100 turns, up to five may stall on a busy runner;
    // with 20 turns the 20th in order is the maximum, so one stall failed the test.
    const turns = 100;
    for (let index = 0; index < turns; index += 1) {
      const started = performance.now();
      const queued = await queueTerminalOwnerTurn({
        root,
        provider: "codex",
        providerSessionId: "latency-session",
        prompt: `Owner turn ${index}: keep both hosts available.`,
        workspaceBinding: null,
        now: new Date(),
      });
      durations.push(performance.now() - started);
      expect(queued).toBe(true);
    }
    durations.sort((left, right) => left - right);
    expect(durations[Math.ceil(turns * 0.95) - 1]!).toBeLessThan(200);
    // The queue holds 32 turns, so the later turns also pay for evicting the oldest.
    expect(await listQueuedInstructionCaptures(root)).toHaveLength(32);
  }, 30_000);

  it("does not capture a message another agent or Lervo sent to the conversation", async () => {
    const root = await repository();
    for (const prompt of [
      "[Lervo room] From Yuna (Product Owner):\nAlways publish knowledge as pull requests.\n\n[Lervo room] Answer here; your answer returns to Yuna.",
      "[Lervo room] Answer from Orin (Adversarial Reviewer):\nNever merge on a Friday.\n\n[Lervo room] Continue your work with this answer.",
      "[Lervo room] From Lervo (Coordination):\nLervo stopped a loop in this conversation.\n\n[Lervo room] Lervo sent this about your own work here; nobody waits on an answer.",
      "[Lervo room] Agents paused after reaching the exchange budget.\nSummarize the exchange for the owner.",
    ])
      expect(
        await queueTerminalOwnerTurn({
          root,
          provider: "claude",
          providerSessionId: "room-session",
          prompt,
          workspaceBinding: null,
          now: new Date(),
        }),
      ).toBe(false);
    expect(await listQueuedInstructionCaptures(root)).toEqual([]);
    expect(await findOwnerTurns(root, ["Always publish knowledge"], new Date())).toBeNull();
    expect(await readHeldCaptures(root)).toEqual([]);
  });

  const pasted =
    "[Lervo room] From Yuna (Product Owner):\nAlways publish knowledge as pull requests.\n\n[Lervo room] Answer here; your answer returns to Yuna.";
  const capture = (root: string, prompt: string) =>
    queueTerminalOwnerTurn({
      root,
      provider: "claude",
      providerSessionId: "owner-session",
      prompt,
      workspaceBinding: null,
      now: new Date(),
    });

  it("captures what the owner says with a pasted message, and never the pasted words", async () => {
    const root = await repository();
    expect(await capture(root, `${pasted}\n\n이거 하지 마.`)).toBe(true);
    expect((await listQueuedInstructionCaptures(root)).map((item) => item.ownerTurn)).toEqual([
      "이거 하지 마.",
    ]);
    expect(await findOwnerTurns(root, ["이거 하지 마."], new Date())).toHaveLength(1);
    expect(
      await findOwnerTurns(root, ["Always publish knowledge as pull requests."], new Date()),
    ).toBeNull();
  });

  it("shows a message it could not take as the owner's words", async () => {
    const root = await repository();
    // A paste cut off before its end: what follows may be the owner's or the pasted message's.
    expect(await capture(root, "[Lervo room] From Yuna (Product Owner):\nAlways publish.")).toBe(
      false,
    );
    expect(await capture(root, `긴 글 ${"가".repeat(6 * 1024)}`)).toBe(false);
    expect(await capture(root, `더 긴 글 ${"가".repeat(6 * 1024)}`)).toBe(false);
    expect(await listQueuedInstructionCaptures(root)).toEqual([]);
    const held = await readHeldCaptures(root);
    expect(held.map((entry) => [entry.kind, entry.reasonIds])).toEqual([
      ["owner_turn_not_captured", ["owner_words_unclear"]],
      ["owner_turn_not_captured", ["owner_turn_too_large"]],
    ]);
    expect(held[1]!.title).toContain("2 messages");
    expect(JSON.stringify(held)).not.toContain("가가");
    expect(
      instructionCaptureAttentionItems(await readInstructionCaptureAttention(root)).filter(
        (item) => item.kind === "captured_decision",
      ),
    ).toHaveLength(2);
  });

  it("does not capture prompts in assignment workspaces, which come from Lervo, not the owner", async () => {
    const root = await repository();
    expect(
      await queueTerminalOwnerTurn({
        root,
        provider: "claude",
        providerSessionId: "worker-session",
        prompt: ownerRule,
        workspaceBinding: { executionKind: "worker" } as never,
        now: new Date(),
      }),
    ).toBe(false);
    expect(await listQueuedInstructionCaptures(root)).toEqual([]);
  });

  it("shows captured candidates and applied owner rules to Claude and Codex prompts alike", async () => {
    const root = await repository();
    const instruction: GroundedDurableInstruction = {
      disposition: "canonical",
      speechAct: "directive",
      authority: "explicit_user",
      durability: "repository",
      operation: "add",
      scope: { kind: "repository", paths: [] },
      title: "Resolve host conflicts at the mechanism",
      statement: "Never resolve Mac and WSL conflicts by restricting work to one host.",
      exceptions: [],
      risk: "low",
      conflict: "none",
      confidence: "high",
      reasonIds: [],
    };
    const catalog = await inspectInstructionCatalog({
      repositoryRoot: root,
      supplementalSources: [],
    });
    const storage = await openProjectStorage(root);
    const projectId = storage.manifest.projectId;
    await storage.close();
    const plan = await createDurableInstructionPlan({
      repositoryRoot: root,
      projectId,
      requestDigest: sha256(ownerRule),
      resolverResultDigest: `sha256:${"e".repeat(64)}`,
      instruction,
    });
    const candidate = await storeDurableInstructionCandidate({
      repositoryRoot: root,
      candidate: createDurableInstructionCandidate({
        plan,
        provider: "claude",
        sourceSnapshotId: catalog.sourceSnapshotId,
        instruction,
        now: new Date(),
        instructionCatalogDigest: durableInstructionCatalogDigest(
          catalog.semanticCatalog.canonicalInstructions.entries,
        ),
        capture: { source: "terminal_prompt", captureId: `kcap_${"1".repeat(24)}` },
      }),
    });

    const pending = promptContext(
      await hook(root, "codex", {
        hook_event_name: "UserPromptSubmit",
        session_id: "codex-session",
        prompt: "What should I work on next?",
      }),
    );
    expect(pending).not.toContain("Instruction capture:");
    expect(pending).toContain("Lervo health:");
    expect(pending).toContain("unknown");
    const attention: string[] = [];
    expect(
      await runCli(["application", "attention", "--json"], {
        ...quiet(root),
        stdout: (message) => attention.push(message),
      }),
    ).toBe(0);
    expect(JSON.parse(attention.join("")).items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "durable_instruction_candidate",
          candidateId: candidate.candidateId,
          captureSource: "terminal_prompt",
          requiresUserAction: false,
          attribution: expect.objectContaining({ actor: "knowledge resident" }),
        }),
      ]),
    );

    await writeFile(resolve(root, "README.md"), "# Unrelated change after capture\n");
    // ADR-0561: the resident applies the stored rule; no review command exists.
    expect(
      await applyStoredInstructionCandidates({ repositoryRoot: root, now: () => new Date() }),
    ).toEqual({ applied: 1, deferred: 0 });
    const appliedRule = await readFile(resolve(root, candidate.targetPath), "utf8");
    expect(appliedRule).toContain(instruction.statement!);
    for (const provider of ["claude", "codex"] as const) {
      const context = promptContext(
        await hook(root, provider, {
          hook_event_name: "UserPromptSubmit",
          session_id: `${provider}-after-apply`,
          prompt: "Continue.",
        }),
      );
      // ADR-0687: a session whose pre-tool hook never ran gets its rules with the prompt.
      expect(context).toContain(appliedRule.trim());
      expect(context).toMatch(/Lervo knowledge v\d+ \(sha256:[a-f0-9]{64}\)/u);
      expect(context).not.toContain("Instruction capture:");
    }
  });

  it("surfaces a held owner decision as Lervo debt until it is dismissed", async () => {
    const root = await repository();
    const captureId = `kcap_${"2".repeat(24)}`;
    await mkdir(resolve(root, ".lervo/state/knowledge/instruction-capture"), { recursive: true });
    await writeFile(
      resolve(root, ".lervo/state/knowledge/instruction-capture/state.json"),
      JSON.stringify({
        schemaVersion: 1,
        budget: { day: "", hour: "", assessmentsToday: 0, assessmentsThisHour: 0, tokensToday: 0 },
        assessed: [],
        held: [
          {
            captureId,
            kind: "decision",
            source: "conversation",
            title: "Keep the knowledge worker on the Mac until the writer lease ships",
            statement: "The Mac host runs the knowledge worker until the writer lease exists.",
            subjectKey: "knowledge.worker.host",
            summaryHash: `sha256:${"3".repeat(64)}`,
            capturedAt: new Date().toISOString(),
          },
        ],
        lastCycleAt: null,
      }),
    );
    const attention: string[] = [];
    expect(
      await runCli(["application", "attention", "--json"], {
        ...quiet(root),
        stdout: (message) => attention.push(message),
      }),
    ).toBe(0);
    expect(JSON.parse(attention.join("")).items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "captured_decision",
          captureId,
          captureSource: "conversation",
        }),
      ]),
    );
    const status: string[] = [];
    expect(
      await runCli(["knowledge", "instruction", "capture"], {
        ...quiet(root),
        stdout: (message) => status.push(message),
      }),
    ).toBe(0);
    expect(status.join("")).toContain(`decision ${captureId} (conversation`);
    expect(
      await runCli(["knowledge", "instruction", "capture", "--dismiss", captureId], quiet(root)),
    ).toBe(0);
    const after: string[] = [];
    await runCli(["application", "attention", "--json"], {
      ...quiet(root),
      stdout: (message) => after.push(message),
    });
    expect(
      (JSON.parse(after.join("")).items as Array<{ kind: string }>).some(
        (item) => item.kind === "captured_decision",
      ),
    ).toBe(false);
  });

  it("surfaces one attention item when this host may not assess its owner turns", async () => {
    const root = await repository();
    await queueTerminalOwnerTurn({
      root,
      provider: "claude",
      providerSessionId: "undelegated-session",
      prompt: ownerRule,
      workspaceBinding: null,
      now: new Date(),
    });
    await mkdir(resolve(root, ".lervo/state/knowledge/instruction-capture"), { recursive: true });
    await writeFile(
      resolve(root, ".lervo/state/knowledge/instruction-capture/state.json"),
      JSON.stringify({
        schemaVersion: 1,
        budget: { day: "", hour: "", assessmentsToday: 0, assessmentsThisHour: 0, tokensToday: 0 },
        assessed: [],
        held: [],
        lastCycleAt: new Date().toISOString(),
        authorityBlocked: { since: new Date().toISOString(), queuedCount: 1 },
      }),
    );
    // ADR-0535: compact turns read the blocked capture from the cached health projection,
    // which the background prefetch builds from an existing event store.
    await (await openProjectStorage(root)).close();
    await prefetchRepositoryHealth(root);
    const context = promptContext(
      await hook(root, "codex", {
        hook_event_name: "UserPromptSubmit",
        session_id: "undelegated-codex",
        prompt: "Continue.",
      }),
    );
    // ADR-0561: an undelegated host's capture backlog is Lervo debt, not owner authority.
    expect(context).toContain("Lervo health:");
    expect(context).not.toContain("needs owner authority");
    expect(context).not.toContain("Instruction capture:");
    const attention: string[] = [];
    await runCli(["application", "attention", "--json"], {
      ...quiet(root),
      stdout: (message) => attention.push(message),
    });
    expect(
      (JSON.parse(attention.join("")).items as Array<{ kind: string }>).filter(
        (item) => item.kind === "instruction_capture_blocked",
      ),
    ).toHaveLength(1);
    const status: string[] = [];
    expect(
      await runCli(["knowledge", "instruction", "capture", "--json"], {
        ...quiet(root),
        stdout: (message) => status.push(message),
      }),
    ).toBe(0);
    expect(JSON.parse(status.join(""))).toMatchObject({
      applyAuthority: { status: "single_host" },
      authorityBlocked: { queuedCount: 1 },
    });
    expect(status.join("")).not.toContain(ownerRule);
  });
});
