import { execFileSync } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import { KnowledgeConvergenceRuntimeError } from "../src/failure.js";
import { measuredKnowledgeCall } from "../src/knowledge-call-usage.js";
import { fixture } from "./fixture.js";
import { providerRequests, settleParking } from "./convergence-parking-fixture.js";

/** Whether the record of a generation call is refused, as by a store that cannot be written. */
const store = { refusesGeneration: false };
vi.mock("../src/knowledge-worker-measurement.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/knowledge-worker-measurement.js")>();
  return {
    recordKnowledgeWorkerMeasurement: async (
      input: Parameters<typeof actual.recordKnowledgeWorkerMeasurement>[0],
    ) => {
      if (store.refusesGeneration && input.task === "normalization_generation")
        throw new KnowledgeConvergenceRuntimeError("measurement_unavailable");
      return actual.recordKnowledgeWorkerMeasurement(input);
    },
  };
});

type Fixture = Awaited<ReturnType<typeof fixture>>;
const fixtures: Fixture[] = [];
afterEach(async () => {
  store.refusesGeneration = false;
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/** A checkout whose first generation call holds two documents, answered by a patched provider. */
async function twoDocuments(patch: { find: string; replace: string } | null): Promise<Fixture> {
  const f = await fixture(true);
  fixtures.push(f);
  await writeFile(
    resolve(f.root, "docs/specs/storage.md"),
    "# Storage\n\nThe runtime keeps durable history in the local event store.\n",
  );
  execFileSync("git", ["-C", f.root, "add", "docs/specs"]);
  const author = ["-c", "user.name=Test", "-c", "user.email=test@lervo.invalid"];
  execFileSync("git", ["-C", f.root, ...author, "commit", "-m", "add storage spec"]);
  if (patch !== null) {
    const script = await readFile(f.executable, "utf8");
    expect(script).toContain(patch.find);
    await writeFile(
      f.executable,
      script.replace(patch.find, () => patch.replace),
    );
  }
  return f;
}

/** How many documents each generation call that reached the provider held, in call order. */
const generationCalls = async (f: Fixture) =>
  (await providerRequests(f)).flatMap(({ envelope }) =>
    envelope === undefined ? [] : [envelope.documents.length],
  );

interface Usage {
  stage: string;
  status: string;
  reasonCode: string | null;
  usage: { totalTokens: number } | null;
  turnEventId: string;
  agentId: string | null;
}

const usageOf = (f: Fixture, stage: string) =>
  f.events
    .list({ limit: 1_000, types: ["resource.usage.recorded"] })
    .map(({ payload }) => payload as unknown as Usage)
    .filter((payload) => payload.stage === stage);

it(
  "records each generation call of the worker once, as it does each review call",
  { timeout: 300_000 },
  async () => {
    const f = await twoDocuments(null);
    await settleParking(f, 30);
    const calls = await generationCalls(f);
    const recorded = usageOf(f, "normalization_generation");
    expect(calls.length).toBeGreaterThan(0);
    expect(recorded).toHaveLength(calls.length);
    expect(new Set(recorded.map(({ turnEventId }) => turnEventId)).size).toBe(calls.length);
    for (const call of recorded)
      expect(call).toMatchObject({
        status: "observed",
        channel: "knowledge_worker",
        agentId: expect.stringMatching(/^agt_/u),
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      });
    expect(usageOf(f, "independent_normalization_review").length).toBeGreaterThan(0);
  },
);

it(
  "records a failed generation call as unknown, and the calls that follow it as they were",
  { timeout: 300_000 },
  async () => {
    const f = await twoDocuments({
      find: "if(request.envelope){response=",
      replace:
        "if(request.envelope&&request.envelope.documents.length>1)process.exit(1);\nif(request.envelope){response=",
    });
    await settleParking(f, 30);
    const calls = await generationCalls(f);
    expect(calls[0]).toBe(2);
    const recorded = usageOf(f, "normalization_generation");
    expect(recorded).toHaveLength(calls.length);
    expect(recorded.map(({ status, usage }) => [status, usage?.totalTokens ?? null])).toEqual(
      calls.map((documents) => (documents > 1 ? ["unavailable", null] : ["observed", 15])),
    );
    expect(recorded[0]!.reasonCode).toBe("knowledge_usage_unavailable");
  },
);

it(
  "records a generation call that reported no counters as unknown, never as zero",
  { timeout: 300_000 },
  async () => {
    const f = await twoDocuments({
      find: "console.log(JSON.stringify({is_error:false,result:JSON.stringify(response)",
      replace:
        "if(request.envelope){console.log(JSON.stringify({is_error:false,result:JSON.stringify(response),structured_output:response,permission_denials:[],stop_reason:'tool_use',num_turns:3,usage:{server_tool_use:{web_search_requests:0,web_fetch_requests:0}}}));process.exit(0);}\nconsole.log(JSON.stringify({is_error:false,result:JSON.stringify(response)",
    });
    await settleParking(f, 30);
    const calls = await generationCalls(f);
    const recorded = usageOf(f, "normalization_generation");
    expect(calls.length).toBeGreaterThan(0);
    expect(recorded).toHaveLength(calls.length);
    for (const call of recorded) expect(call).toMatchObject({ status: "unavailable", usage: null });
  },
);

it(
  "asks for no document alone once the usage of the call that held them could not be recorded",
  { timeout: 300_000 },
  async () => {
    const f = await twoDocuments(null);
    store.refusesGeneration = true;
    for (let cycle = 0; cycle < 30; cycle += 1) {
      await settleParking(f, 1);
      if ((await generationCalls(f)).length > 0) break;
    }
    expect(await generationCalls(f)).toEqual([2]);
  },
);

it("says that the measurement is missing when the record of a call cannot be stored", async () => {
  const f = await fixture();
  fixtures.push(f);
  const refusing = {
    get: () => null,
    transact: () => {
      throw new Error("event store unavailable");
    },
  };
  const failure = new Error("the provider failed");
  const run = (call: () => Promise<never> | Promise<{ response: object; usage: null }>) =>
    measuredKnowledgeCall({
      context: { storage: { ...f.storage, events: refusing }, provider: "claude" } as never,
      state: { snapshotHash: `sha256:${"3".repeat(64)}` } as never,
      authority: { agent: { agentId: "agt_aaaaaaaaaaaaaaaaaaaaaaaa" } } as never,
      task: "normalization_generation",
      admissionObservationHash: `sha256:${"5".repeat(64)}`,
      contextDocuments: [],
      call: call as never,
    });
  await expect(run(async () => ({ response: {}, usage: null }))).rejects.toMatchObject({
    code: "measurement_unavailable",
  });
  const both = await run(() => Promise.reject(failure)).catch((error: unknown) => error);
  expect(both).toMatchObject({ code: "measurement_unavailable" });
  expect(((both as Error).cause as AggregateError).errors).toContain(failure);
});
