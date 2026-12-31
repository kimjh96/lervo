// One pass of a judgment beside the cycles, as the process that runs it calls it (ADR-1147).
import { applyInitPlan, createInitPlan } from "@lervo/project";
import type { KnowledgeStoreStorage, ProjectStorage } from "@lervo/project-storage";
import { beforeEach, expect, it, vi } from "vitest";

import { checkAgentMemoryAgainstCanon } from "../src/agent-memory-canon.js";
import { judgeMemoryGround } from "../src/agent-memory-ground.js";
import { readAgentMemoryStepFailures } from "../src/agent-memory-step-failures.js";
import { runDecisionComparisonPass } from "../src/decision-comparison-pass.js";
import { residentJudgment, residentJudgmentsIn } from "../src/resident-judgments.js";
import type { AutonomousKnowledgeWorkerInput } from "../src/loop-options.js";
import {
  activateEventWriter,
  isolateKnowledgeStoreState,
  temporaryDirectory,
} from "./knowledge-store-checkout-fixture.js";

vi.mock(import("../src/agent-memory-canon.js"), async (original) => ({
  ...(await original()),
  checkAgentMemoryAgainstCanon: vi.fn(),
}));
vi.mock(import("../src/agent-memory-ground.js"), async (original) => ({
  ...(await original()),
  judgeMemoryGround: vi.fn(),
}));
vi.mock(import("../src/decision-comparison-pass.js"), async (original) => ({
  ...(await original()),
  runDecisionComparisonPass: vi.fn(),
}));
const canon = vi.mocked(checkAgentMemoryAgainstCanon);
const ground = vi.mocked(judgeMemoryGround);
const comparison = vi.mocked(runDecisionComparisonPass);

isolateKnowledgeStoreState();
let root: string;
let storage: ProjectStorage;
const onFailure = vi.fn();
beforeEach(async () => {
  vi.resetAllMocks();
  root = await temporaryDirectory("lervo-resident-judgments-");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_judgments0001" }));
  storage = { paths: { repositoryRoot: root } } as ProjectStorage;
});
const call = () => ({
  repositoryRoot: root,
  provider: "claude" as const,
  executable: "/bin/provider",
  admissionDirectory: "/admission",
});
const control = (signal = new AbortController().signal) => ({ signal, onFailure });
/** A store that is closed answers no read. */
const open = (store: KnowledgeStoreStorage) => {
  try {
    store.events.get("evt_none00000001");
    return true;
  } catch {
    return false;
  }
};

it.each([
  ["memory_canon", canon],
  ["memory_ground", ground],
] as const)("runs %s with its provider on the open store, and closes it", async (kind, pass) => {
  await activateEventWriter(root);
  const answer = { calls: 1 } as never;
  const stores: KnowledgeStoreStorage[] = [];
  pass.mockImplementation(async (_context: unknown, store: KnowledgeStoreStorage) => {
    expect(open(store)).toBe(true);
    stores.push(store);
    return answer;
  });
  const { signal } = new AbortController();
  expect(await residentJudgmentsIn(storage)(kind, call(), control(signal))).toBe(answer);
  const { repositoryRoot: _root, ...provider } = call();
  expect(pass.mock.calls[0]![0]).toMatchObject({ storage, signal, ...provider });
  expect(stores.map(open)).toEqual([false]);
  expect(onFailure).not.toHaveBeenCalled();
});

it("asks nothing for a store that takes no write from this host", async () => {
  expect(await residentJudgmentsIn(storage)("memory_canon", call(), control())).toBeNull();
  expect(canon).not.toHaveBeenCalled();
});

it("keeps a pass's failure as its step's and gives it, but not one a stop cut short", async () => {
  await activateEventWriter(root);
  const failure = Object.assign(new Error("no answer"), { code: "provider_gone" });
  ground.mockRejectedValue(failure);
  const judge = residentJudgmentsIn(storage);
  await expect(judge("memory_ground", call(), control())).rejects.toBe(failure);
  const kept = [expect.objectContaining({ step: "ground", code: "no answer", failures: 1 })];
  expect(await readAgentMemoryStepFailures(root)).toEqual(kept);
  const stop = new AbortController();
  canon.mockImplementation(async () => {
    stop.abort();
    throw failure;
  });
  expect(await judge("memory_canon", call(), control(stop.signal))).toBeNull();
  expect(await readAgentMemoryStepFailures(root)).toEqual(kept);
});

it("gives a comparison's result with the requests its pass read, or with none", async () => {
  const result = { calls: 0 } as never;
  const requests = [{ checkout: root, path: "a.md", blob: "b", requestedAt: "" }] as never;
  comparison.mockResolvedValueOnce(result);
  const judge = residentJudgmentsIn(storage);
  expect(await judge("decision_comparison", call(), control())).toEqual({ result, looked: null });
  comparison.mockImplementationOnce(async (_context, seen) => {
    seen!.look(requests);
    return result;
  });
  expect(await judge("decision_comparison", call(), control())).toEqual({
    result,
    looked: requests,
  });
});

it("hands a resident's provider to where its composition judges, and names what failed", async () => {
  const judge = vi.fn(async (_kind: unknown, _call: unknown, given: ReturnType<typeof control>) => {
    given.onFailure("unkept");
    return null;
  });
  const { repositoryRoot: _root, ...provider } = call();
  const worker = { storage, judge, onFailure, ...provider };
  const { signal } = new AbortController();
  const input = worker as unknown as AutonomousKnowledgeWorkerInput;
  expect(await residentJudgment(input, "memory_ground", signal)).toBeNull();
  expect(judge).toHaveBeenCalledWith("memory_ground", call(), expect.objectContaining({ signal }));
  expect(onFailure).toHaveBeenCalledWith("unkept", "memory_ground");
});
