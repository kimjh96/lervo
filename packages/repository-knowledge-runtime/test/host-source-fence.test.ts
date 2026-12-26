import { writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { KnowledgeConvergenceInput } from "@lervo/repository-knowledge";

import { discoverConvergenceBaseline } from "../src/baseline.js";
import { CONVERGENCE_DELEGATION_PATH } from "../src/delegation.js";
import { createConvergenceRuntimeHost } from "../src/host.js";
import {
  captureConvergenceSources,
  captureConvergenceSourcesWithChangedPaths,
} from "../src/source-capture.js";
import { fixture } from "./fixture.js";

vi.mock("../src/source-capture.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/source-capture.js")>();
  return {
    ...actual,
    captureConvergenceSources: vi.fn(actual.captureConvergenceSources),
    captureConvergenceSourcesWithChangedPaths: vi.fn(
      actual.captureConvergenceSourcesWithChangedPaths,
    ),
  };
});

/** An exact fence and an awaited check capture through different functions; both count. */
const captureSpies = () => [
  vi.mocked(captureConvergenceSources),
  vi.mocked(captureConvergenceSourcesWithChangedPaths),
];
const forgetCaptures = () => captureSpies().forEach((spy) => spy.mockClear());
const captures = () => captureSpies().reduce((sum, spy) => sum + spy.mock.calls.length, 0);

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  forgetCaptures();
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

async function currentState(delegated = false) {
  const f = await fixture(delegated);
  fixtures.push(f);
  const baseline = await discoverConvergenceBaseline(f.root, f.events, f.artifacts);
  const capture = captureConvergenceSources(f.root, baseline.policyHash);
  const state: KnowledgeConvergenceInput = {
    schemaVersion: 1,
    obligationId: "kconv_source_fence",
    baseline,
    snapshotHash: capture.snapshotHash,
    receipts: [],
    stageData: { sourceCapture: capture },
  };
  const host = createConvergenceRuntimeHost({
    storage: f.storage,
    provider: "claude",
    executable: f.executable,
    admissionDirectory: f.admissionDirectory,
    signal: new AbortController().signal,
    liveWorkPending: async () => false,
    assertSourceExact: () => {},
    assertSourceCurrent: async () => {},
  });
  forgetCaptures();
  return { f, state, host };
}

it("reuses the pre-stage capture for the owner's immediately following currency check", async () => {
  const { state, host } = await currentState();
  await expect(host.prepareStage!("assessment", state)).resolves.toBeNull();
  await host.assertCurrent(state);
  // The closing capture of the currency check still runs.
  expect(captures()).toBe(2);
});

it("captures again once any I/O turn separates the pre-stage check from the currency check", async () => {
  const { state, host } = await currentState();
  await host.prepareStage!("assessment", state);
  await new Promise((resolveTurn) => setImmediate(resolveTurn));
  await host.assertCurrent(state);
  expect(captures()).toBe(3);
});

it("captures again for a different state and for a repeated currency check", async () => {
  const { state, host } = await currentState();
  await host.prepareStage!("assessment", state);
  await host.assertCurrent({ ...state });
  await host.assertCurrent(state);
  expect(captures()).toBe(5);
});

it("still rejects source bytes edited between the pre-stage and currency checks", async () => {
  const { f, state, host } = await currentState();
  await host.prepareStage!("assessment", state);
  writeFileSync(resolve(f.root, "docs/specs/runtime.md"), "# Runtime\n\nEdited.\n");
  await expect(host.assertCurrent(state)).rejects.toMatchObject({ code: "source_bytes_changed" });
});

it("answers a settlement's source fence and its authority apart, the authority without a capture", async () => {
  const { f, state, host } = await currentState(true);
  const receipt = { stage: "assessment" as const, artifactHash: state.snapshotHash };
  const settling = { ...state, receipts: [{ ...receipt, snapshotHash: state.snapshotHash }] };
  await host.assertCurrent(settling);
  forgetCaptures();

  host.assertSettlement(settling);
  expect(captures()).toBe(1);
  host.assertSettlementAuthority(settling);
  expect(captures()).toBe(1);

  writeFileSync(
    resolve(f.root, CONVERGENCE_DELEGATION_PATH),
    JSON.stringify({ ...f.delegation, state: "revoked" }),
  );
  expect(() => host.assertSettlementAuthority(settling)).toThrowError(
    expect.objectContaining({ code: "knowledge_authority_unavailable" }),
  );
  expect(captures()).toBe(1);
});
