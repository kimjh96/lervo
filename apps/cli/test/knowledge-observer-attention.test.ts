// pli_85ab3e21: a failed part of the detached knowledge observer is kept and shown, never swallowed.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { knowledgeObserverAttentionItems } from "../src/knowledge-observer-attention.js";
import {
  keepKnowledgeObserverStep,
  knowledgeObserverFailureCode,
  readKnowledgeObserverFailures,
} from "../src/knowledge-observer-failures.js";
import { formatOperatingAttention } from "../src/operating-attention-format.js";
import { createOperatingAttentionReport } from "../src/operating-attention-projection.js";

/** The kept failures; a record that does not read fails the test. */
const keptFailures = async (root: string) => {
  const reading = await readKnowledgeObserverFailures(root);
  if (reading.status !== "read")
    throw new Error(`the failure record does not read: ${reading.reason}`);
  return reading.failures;
};

const observedAt = new Date("2026-12-18T09:30:00.000Z");
const report = (failures: Awaited<ReturnType<typeof readKnowledgeObserverFailures>> | null) =>
  createOperatingAttentionReport({
    projectId: "prj_0123456789abcdef",
    workstream: null,
    workstreamFreshness: null,
    canonicalization: { coverage: "complete", candidates: [] },
    knowledgeLifecycle: { coverage: "complete", issues: [] },
    knowledgeObserverFailures: failures,
    observedAt,
  });

async function checkout(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-observer-attention-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

describe("a failed knowledge observer step (pli_85ab3e21)", () => {
  it("is kept per step from its first failure until that step succeeds", async () => {
    const root = await checkout();
    await keepKnowledgeObserverStep(root, "session", "first", new Date("2026-12-18T09:00:00.000Z"));
    await keepKnowledgeObserverStep(root, "observer", "slot", new Date("2026-12-18T09:05:00.000Z"));
    await keepKnowledgeObserverStep(
      root,
      "session",
      "second",
      new Date("2026-12-18T09:10:00.000Z"),
    );
    expect(await keptFailures(root)).toEqual([
      {
        step: "observer",
        code: "slot",
        firstAt: "2026-12-18T09:05:00.000Z",
        lastAt: "2026-12-18T09:05:00.000Z",
        failures: 1,
      },
      {
        step: "session",
        code: "second",
        firstAt: "2026-12-18T09:00:00.000Z",
        lastAt: "2026-12-18T09:10:00.000Z",
        failures: 2,
      },
    ]);
    // One step's success clears only that step.
    await keepKnowledgeObserverStep(root, "session", null, observedAt);
    expect((await keptFailures(root)).map(({ step }) => step)).toEqual(["observer"]);
  });

  it("names the error's code beside its message, cut to the kept length", () => {
    const denied = Object.assign(new Error("unable to open database file"), { code: "EACCES" });
    expect(knowledgeObserverFailureCode(denied)).toBe("EACCES: unable to open database file");
    expect(knowledgeObserverFailureCode(new Error("EACCES: permission denied"))).toBe(
      "EACCES: permission denied",
    );
    expect(knowledgeObserverFailureCode(new Error("x".repeat(300)))).toHaveLength(200);
  });

  it("is one observed item per step that the next Stop runs again, never the owner's", async () => {
    const root = await checkout();
    await keepKnowledgeObserverStep(
      root,
      "observer",
      "EACCES: unable to open database file",
      new Date("2026-12-18T09:00:00.000Z"),
    );
    await keepKnowledgeObserverStep(
      root,
      "observer",
      "EACCES: unable to open database file",
      new Date("2026-12-18T09:10:00.000Z"),
    );
    const shown = report(await readKnowledgeObserverFailures(root));
    expect(shown.summary.userActionCount).toBe(0);
    expect(shown.items).toEqual([
      expect.objectContaining({
        kind: "knowledge_observer_failed",
        itemId: "knowledge_observer_failed:observer",
        state: "observed",
        step: "observer",
        code: "EACCES: unable to open database file",
        firstAt: "2026-12-18T09:00:00.000Z",
        since: "2026-12-18T09:10:00.000Z",
        ageSeconds: 1800,
        failures: 2,
        actionOwner: "agent",
        requiresUserAction: false,
        blocking: false,
        recordedInstruction: expect.stringContaining("observed nothing"),
        attribution: expect.objectContaining({
          actor: "knowledge observer",
          requiresUserAction: false,
          recommendation: expect.stringMatching(/^Run observer again at the next Stop/u),
        }),
      }),
    ]);
    expect(formatOperatingAttention(shown)).toContain(
      "observer · EACCES: unable to open database file · failed 2 times · from 2026-12-18T09:00:00.000Z",
    );
  });

  it("says a delivery left unobserved is tried again at the next delivery (ADR-0900)", async () => {
    const root = await checkout();
    await keepKnowledgeObserverStep(root, "delivery", "EACCES: pending", observedAt);
    const [item] = report(await readKnowledgeObserverFailures(root)).items;
    expect(item).toMatchObject({
      itemId: "knowledge_observer_failed:delivery",
      step: "delivery",
      recordedInstruction: expect.stringMatching(
        /left at least one delivery with no observation to come.*The next delivery is left for the observer again/u,
      ),
      attribution: {
        recommendation: expect.stringMatching(/^Leave the next delivery for the observer;/u),
      },
    });
  });

  it("shows nothing when the record did not read", () => {
    expect(knowledgeObserverAttentionItems(null, observedAt)).toEqual([]);
    expect(report(null).items).toEqual([]);
  });
});
