import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { readAgentMemoryStepFailures } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it, onTestFinished } from "vitest";

import { agentMemoryStepAttentionItems } from "../src/agent-memory-step-attention.js";
import { formatOperatingAttention } from "../src/operating-attention-format.js";
import { createOperatingAttentionReport } from "../src/operating-attention-projection.js";

const observedAt = new Date("2026-12-08T09:30:00.000Z");
const report = (failures: Awaited<ReturnType<typeof readAgentMemoryStepFailures>> | null) =>
  createOperatingAttentionReport({
    projectId: "prj_0123456789abcdef",
    workstream: null,
    workstreamFreshness: null,
    canonicalization: { coverage: "complete", candidates: [] },
    knowledgeLifecycle: { coverage: "complete", issues: [] },
    agentMemoryStepFailures: failures,
    observedAt,
  });

describe("a failed agent memory step (rule_71ba2fb3)", () => {
  it("is one observed item per step that the knowledge resident runs again, never the owner's", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-step-attention-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    // What the resident keeps after the count failed twice.
    const state = resolve(root, ".lervo/state/knowledge/agent-memory");
    const keep = (steps: object) =>
      mkdir(state, { recursive: true }).then(() =>
        writeFile(resolve(state, "steps.json"), JSON.stringify({ schemaVersion: 1, steps })),
      );
    await keep({
      unused: {
        code: "sessions unreadable",
        firstAt: "2026-12-08T09:00:00.000Z",
        lastAt: "2026-12-08T09:10:00.000Z",
        failures: 2,
      },
    });
    const shown = report(await readAgentMemoryStepFailures(root));
    expect(shown.summary.userActionCount).toBe(0);
    expect(shown.items).toEqual([
      expect.objectContaining({
        kind: "agent_memory_step_failed",
        itemId: "agent_memory_step_failed:unused",
        state: "observed",
        step: "unused",
        code: "sessions unreadable",
        firstAt: "2026-12-08T09:00:00.000Z",
        since: "2026-12-08T09:10:00.000Z",
        ageSeconds: 1800,
        failures: 2,
        actionOwner: "agent",
        requiresUserAction: false,
        blocking: false,
        recordedInstruction: expect.stringContaining(
          "failed 2 times since 2026-12-08T09:00:00.000Z",
        ),
        attribution: expect.objectContaining({
          actor: "knowledge resident",
          requiresUserAction: false,
          recommendation: expect.stringMatching(/^Run unused again when it is next due/u),
        }),
      }),
    ]);
    expect(formatOperatingAttention(shown)).toContain(
      "unused · sessions unreadable · failed 2 times · from 2026-12-08T09:00:00.000Z",
    );
    // The step's next success leaves no failure, and no item.
    await keep({});
    expect(report(await readAgentMemoryStepFailures(root)).items).toEqual([]);
  });

  it("says a failed cycle ran no step after its throw", () => {
    const [cycle, rise] = agentMemoryStepAttentionItems(
      [
        {
          step: "cycle",
          code: "store unreadable",
          firstAt: "2026-12-08T09:00:00.000Z",
          lastAt: "2026-12-08T09:00:00.000Z",
          failures: 1,
        },
        {
          step: "rise",
          code: "roles unreadable",
          firstAt: "2026-12-08T09:00:00.000Z",
          lastAt: "2026-12-08T09:00:00.000Z",
          failures: 1,
        },
      ],
      observedAt,
    );
    expect(cycle!.instruction).toContain("in its next cycle; no step of the failed cycle ran");
    expect(cycle!.instruction).not.toContain("the steps after it still ran");
    expect(rise!.instruction).toContain("the steps after it still ran");
  });

  it("shows nothing when the record did not read", () => {
    expect(agentMemoryStepAttentionItems(null, observedAt)).toEqual([]);
    expect(report(null).items).toEqual([]);
  });
});
