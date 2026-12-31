import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  resolveProjectPaths,
} from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import type { AgentMemoryEntry } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkAgentMemoryAgainstCanon } from "../src/agent-memory-canon.js";
import { recordAgentMemory } from "../src/agent-memory-store.js";
import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "../src/instruction-capture-assessment.js";
import { recordKnowledgeDelivery } from "../src/knowledge-store-delivery.js";

// ADR-0951 and ADR-0973: how fast a pass of the check against canon asks, and which entries first.

vi.mock("../src/instruction-capture-assessment.js", async (original) => ({
  ...(await original<typeof import("../src/instruction-capture-assessment.js")>()),
  runGovernedCaptureCall: vi.fn(),
}));
const governed = vi.mocked(runGovernedCaptureCall);

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
const asked: string[] = [];
beforeEach(() => {
  asked.length = 0;
  governed.mockReset();
  governed.mockImplementation(async (input) => {
    const request = (await input.request()) as unknown as { untrustedEntry: { subject: string } };
    asked.push(request.untrustedEntry.subject);
    const value = { schemaVersion: 1, verdict: "consistent", ruleIds: [] };
    return { status: "assessed", provider: "claude", value, usage: null };
  });
});
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const ruleIds = [`rule_${"1".repeat(24)}`, `rule_${"2".repeat(24)}`];
const digest = (index: number) => `sha256:${index.toString(16).padStart(64, "0")}`;
const start = "2026-12-01T12:00:00.000Z";

/** A project whose rules take two calls for one entry. */
async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-pace-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_pace001" }));
  await mkdir(resolve(root, "docs/instructions/generated"), { recursive: true });
  for (const id of ruleIds)
    await writeFile(
      resolve(root, `docs/instructions/generated/${id}.md`),
      `# Rule ${id}\n\n${"Keep every line short. ".repeat(600)}\n`,
    );
  const paths = resolveProjectPaths(root);
  const manifest = await loadProjectManifest(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: manifest.projectId,
    writableEventSchemaVersion: 22,
  });
  opened.push(events);
  return {
    manifest,
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: 22,
    close: async () => {},
  };
}

/** Records one lesson per subject, each written an hour after the one before it. */
async function lessons(storage: ProjectStorage, subjects: readonly string[]) {
  const itemIds = new Map<string, string>();
  for (const [hour, subject] of subjects.entries()) {
    const entry: AgentMemoryEntry = {
      schemaVersion: 1,
      agentId,
      workspaceId: null,
      subject,
      kind: "decision",
      text: `A lesson on ${subject}.`,
      scope: { paths: [], actions: ["merge"] },
      source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
      anchors: [],
      closesOn: [],
      level: "agent",
      recordedAt: `2026-12-01T0${hour}:00:00.000Z`,
    };
    const { itemId } = await recordAgentMemory(storage, {
      entry,
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    itemIds.set(subject, itemId);
  }
  return itemIds;
}

let delivery = 0;
function deliver(storage: ProjectStorage, itemId: string, form: "text" | "subject", at: string) {
  delivery += 1;
  recordKnowledgeDelivery(
    storage,
    {
      sessionDigest: digest(delivery),
      agentId,
      adapter: "claude",
      turnDigest: digest(delivery),
      version: 1,
      trigger: "tool_call",
      decision: "context",
      selectedRuleIds: [],
      loadedRuleIds: [],
      omittedRules: [],
      outputCharacters: 10,
      memory: {
        selectedMemoryIds: [itemId],
        loadedMemory: [{ itemId, form, anchors: "none" }],
        omittedMemory: [],
      },
    },
    new Date(at),
  );
}

function context(storage: ProjectStorage, now: () => Date = () => new Date(start)) {
  return {
    storage,
    provider: "claude" as const,
    signal: new AbortController().signal,
    liveWorkPending: async () => false,
    now,
  };
}

/** A pass whose clock moves only by its waits and by `callMilliseconds` for each call. */
function paced(storage: ProjectStorage, callMilliseconds = 0, beforeMilliseconds = 0) {
  let at = Date.parse(start);
  const waits: number[] = [];
  const startedAt: number[] = [];
  const answer = governed.getMockImplementation()!;
  governed.mockImplementation(async (input) => {
    startedAt.push((at - Date.parse(start)) / 1000);
    at += beforeMilliseconds;
    // The answer's time starts where the call asks, as in the real one.
    const request = await input.request();
    at += callMilliseconds;
    return answer({ ...input, request: async () => request });
  });
  const run = () =>
    checkAgentMemoryAgainstCanon(
      context(storage, () => new Date(at)),
      storage,
      async (time) => {
        waits.push(time);
        at += time;
      },
    );
  return { run, waits, startedAt };
}

/** One clock for several passes: it moves to the next wake-up once every pass still running sleeps. */
function sharedClock(passes: number) {
  let at = Date.parse(start);
  let awake = passes;
  const sleeping: { until: number; wake: () => void }[] = [];
  const move = () => {
    if (awake > 0 || sleeping.length === 0) return;
    const next = Math.min(...sleeping.map((one) => one.until));
    const [first] = sleeping.splice(
      sleeping.findIndex((one) => one.until === next),
      1,
    );
    at = next;
    awake += 1;
    first!.wake();
  };
  return {
    now: () => new Date(at),
    sleep: (milliseconds: number) =>
      new Promise<void>((wake) => {
        sleeping.push({ until: at + milliseconds, wake });
        awake -= 1;
        move();
      }),
    leave: () => {
      awake -= 1;
      move();
    },
  };
}

/** A pass whose waits between calls end at once. */
const check = (input: InstructionCaptureContext, storage: ProjectStorage) =>
  checkAgentMemoryAgainstCanon(input, storage, async () => undefined);

const reachedFile = (storage: ProjectStorage) =>
  resolve(storage.paths.repositoryRoot, ".lervo/state/knowledge/agent-memory/reached.json");

describe("the pace of the check against canon (ADR-0973, ADR-0991)", () => {
  it("rests as long as each answer took, until none is due", async () => {
    const storage = await project();
    await lessons(storage, ["a", "b", "c"]);
    const pass = paced(storage, 12_000);
    expect(await pass.run()).toMatchObject({ calls: 6, checked: 3, due: 0, ended: "none_due" });
    expect(pass.startedAt).toEqual([0, 24, 48, 72, 96, 120]);
    // Nothing follows the last answer, so the pass does not wait after it.
    expect(pass.waits).toEqual([12_000, 12_000, 12_000, 12_000, 12_000]);
  });

  it("rests four seconds after an answer that came sooner", async () => {
    const storage = await project();
    await lessons(storage, ["a"]);
    const pass = paced(storage, 1_000);
    expect(await pass.run()).toMatchObject({ calls: 2, checked: 1 });
    expect(pass.waits).toEqual([4_000]);
  });

  it("counts only the answer in the rest, not what came before the question", async () => {
    const storage = await project();
    await lessons(storage, ["a", "b"]);
    const pass = paced(storage, 6_000, 40_000);
    expect(await pass.run()).toMatchObject({ calls: 4, checked: 2, failed: 0 });
    expect(pass.waits).toEqual([6_000, 6_000, 6_000]);
  });

  it("rests thirty seconds after a call that ended before it asked anything", async () => {
    const storage = await project();
    await lessons(storage, ["a", "b"]);
    const pass = paced(storage, 1_000, 40_000);
    governed.mockImplementationOnce(async () => ({ status: "failed" }));
    expect(await pass.run()).toMatchObject({ failed: 1 });
    expect(pass.waits[0]).toBe(30_000);
  });

  it("rests thirty seconds after a call that gave no answer to read, or longer if it took longer", async () => {
    const storage = await project();
    await lessons(storage, ["a", "b", "c"]);
    const quick = paced(storage, 1_000);
    governed.mockResolvedValueOnce({ status: "failed" });
    expect(await quick.run()).toMatchObject({ calls: 5, checked: 2, failed: 1 });
    expect(quick.waits).toEqual([30_000, 4_000, 4_000, 4_000]);

    const other = await project();
    await lessons(other, ["a", "b"]);
    const slow = paced(other, 45_000);
    const answer = governed.getMockImplementation()!;
    governed.mockImplementationOnce(async (input) => {
      await answer(input);
      return { status: "failed" };
    });
    expect(await slow.run()).toMatchObject({ failed: 1 });
    expect(slow.waits[0]).toBe(45_000);
  });

  it.each(["answered", "failed"] as const)(
    "rests no longer than a call may run when the Mac slept during a call that %s",
    async (end) => {
      const storage = await project();
      await lessons(storage, ["a", "b"]);
      const pass = paced(storage, 8 * 60 * 60 * 1_000);
      const answer = governed.getMockImplementation()!;
      governed.mockImplementationOnce(async (input) => {
        const verdict = await answer(input);
        return end === "failed" ? { status: "failed" } : verdict;
      });
      expect(await pass.run()).toMatchObject({ calls: 1, ended: "time_spent" });
      expect(pass.waits).toEqual([120_000]);
    },
  );

  it("ends a pass after five minutes, and the next goes on where it stopped", async () => {
    const storage = await project();
    await lessons(storage, ["a", "b", "c", "d", "e", "f"]);
    const pass = paced(storage, 15_000);
    expect(await pass.run()).toMatchObject({ calls: 10, checked: 5, due: 1, ended: "time_spent" });
    expect(await pass.run()).toMatchObject({ calls: 2, checked: 1, due: 0, ended: "none_due" });
  });

  it.each([1_000, 4_200, 20_000])(
    "shares the host's one gap between two repositories when an answer takes %i ms",
    async (callMilliseconds) => {
      const subjects = ["a", "b", "c", "d", "e", "f", "g", "h"];
      const storages = [await project(), await project()];
      for (const storage of storages) await lessons(storage, subjects);
      const clock = sharedClock(storages.length);
      const callers: number[] = [];
      let taken = false;
      const answer = governed.getMockImplementation()!;
      governed.mockImplementation(async (input) => {
        if (taken) return { status: "deferred", reason: "knowledge_foreground_yield" };
        taken = true;
        callers.push(storages.findIndex((storage) => storage === input.context.storage));
        await clock.sleep(callMilliseconds);
        taken = false;
        return answer(input);
      });
      await Promise.all(
        storages.map(async (storage) => {
          await checkAgentMemoryAgainstCanon(context(storage, clock.now), storage, clock.sleep);
          clock.leave();
        }),
      );
      // Neither waits for the other to run out of entries: each has its share of the first calls.
      const first = callers.slice(0, 10);
      expect(first).toHaveLength(10);
      expect(Math.abs(first.filter((caller) => caller === 0).length - 5)).toBeLessThanOrEqual(1);
    },
  );

  it("asks the same call again after three seconds when another background call runs", async () => {
    const storage = await project();
    await lessons(storage, ["a"]);
    const pass = paced(storage);
    governed.mockResolvedValueOnce({ status: "deferred", reason: "knowledge_foreground_yield" });
    expect(await pass.run()).toMatchObject({
      ...{ calls: 2, noGap: 1, checked: 1, failed: 0 },
      deferral: null,
    });
    expect(pass.waits).toEqual([3_000, 4_000]);
    const ids = governed.mock.calls.map(([input]) => input.call.captureId);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it("counts each time it found no gap, so a pass that made no call does not look idle", async () => {
    const storage = await project();
    await lessons(storage, ["a"]);
    governed.mockResolvedValue({ status: "deferred", reason: "knowledge_foreground_yield" });
    expect(await paced(storage).run()).toMatchObject({
      ...{ calls: 0, noGap: 100, due: 1 },
      ended: "time_spent",
    });
  });

  it("ends the pass, naming the reason, when a gap would not let the call run", async () => {
    const storage = await project();
    await lessons(storage, ["a"]);
    const pass = paced(storage);
    governed.mockResolvedValueOnce({ status: "deferred", reason: "knowledge_provider_paused" });
    expect(await pass.run()).toMatchObject({
      calls: 0,
      due: 1,
      ended: "deferred",
      deferral: "knowledge_provider_paused",
    });
    expect(pass.waits).toEqual([]);
  });

  it("asks first about the entry whose text an agent last received", async () => {
    const storage = await project();
    const itemIds = await lessons(storage, ["old", "named", "newest"]);
    // Deliveries before the first read stay unread: its cost never follows the store's history.
    deliver(storage, itemIds.get("named")!, "text", "2026-12-01T09:00:00.000Z");
    governed.mockResolvedValueOnce({ status: "deferred", reason: "knowledge_provider_paused" });
    const listed = vi.spyOn(storage.events, "list");
    const deferred = await check(context(storage), storage);
    expect(deferred).toMatchObject({ calls: 0, due: 3, ended: "deferred" });
    const starts = listed.mock.calls.flatMap(([query]) =>
      query?.types?.includes("knowledge.delivery.recorded") ? [query.afterSeq] : [],
    );
    expect(starts).toEqual([storage.events.latestSeq?.()]);
    expect(JSON.parse(await readFile(reachedFile(storage), "utf8"))).toMatchObject({ at: {} });

    deliver(storage, itemIds.get("old")!, "text", "2026-12-01T10:00:00.000Z");
    // A subject line gives the agent no lesson to follow, so it moves nothing.
    deliver(storage, itemIds.get("named")!, "subject", "2026-12-01T11:00:00.000Z");
    await check(context(storage), storage);
    expect(asked).toEqual(["old", "old", "newest", "newest", "named", "named"]);
  });

  it("falls back to the time written when the record of deliveries does not read", async () => {
    const storage = await project();
    const itemIds = await lessons(storage, ["old", "newest"]);
    deliver(storage, itemIds.get("old")!, "text", "2026-12-01T10:00:00.000Z");
    await mkdir(resolve(reachedFile(storage), ".."), { recursive: true });
    await writeFile(reachedFile(storage), '{"schemaVersion":1,"afterSeq":0,"at":{"x":1}}');
    await check(context(storage), storage);
    expect(asked).toEqual(["newest", "newest", "old", "old"]);
  });

  it("keeps the last delivery of current entries only, and writes nothing when nothing is new", async () => {
    const storage = await project();
    const itemIds = await lessons(storage, ["a"]);
    const kept = async () =>
      (JSON.parse(await readFile(reachedFile(storage), "utf8")) as { at: object }).at;
    await check(context(storage), storage);
    deliver(storage, itemIds.get("a")!, "text", "2026-12-01T10:00:00.000Z");
    deliver(storage, `memory_${"f".repeat(24)}`, "text", "2026-12-01T10:00:00.000Z");
    // A write replaces the file, so a file left alone keeps its number.
    const files = new Set<number>();
    for (let read = 0; read < 3; read += 1) {
      await check(context(storage), storage);
      expect(await kept()).toEqual({ [itemIds.get("a")!]: "2026-12-01T10:00:00.000Z" });
      files.add((await stat(reachedFile(storage))).ino);
    }
    expect(files.size).toBe(1);
  });

  it("drops the delivery of an entry that is no longer current, with no new delivery", async () => {
    const storage = await project();
    await lessons(storage, ["a"]);
    await check(context(storage), storage);
    const kept = JSON.parse(await readFile(reachedFile(storage), "utf8")) as object;
    const at = { [`memory_${"f".repeat(24)}`]: "2026-12-01T10:00:00.000Z" };
    await writeFile(reachedFile(storage), JSON.stringify({ ...kept, at }));
    await check(context(storage), storage);
    expect(JSON.parse(await readFile(reachedFile(storage), "utf8"))).toEqual({ ...kept, at: {} });
  });
});

describe("the ways the check against canon stops", () => {
  const checksFile = (storage: ProjectStorage) =>
    resolve(storage.paths.repositoryRoot, ".lervo/state/knowledge/agent-memory/canon-checks.json");
  const kept = async (storage: ProjectStorage) => {
    const state = JSON.parse(await readFile(checksFile(storage), "utf8")) as {
      judged: object;
      failed: object;
    };
    return { judged: Object.keys(state.judged).length, failed: Object.keys(state.failed).length };
  };
  /** Runs `before` ahead of the given call; what it returns takes the place of the answer. */
  function atCall(
    call: number,
    before: () => Promise<Awaited<ReturnType<typeof runGovernedCaptureCall>> | undefined>,
  ) {
    const answer = governed.getMockImplementation()!;
    governed.mockImplementation(async (input) => {
      const instead = governed.mock.calls.length === call ? await before() : undefined;
      return instead ?? answer(input);
    });
  }

  it("starts no call after the resident stops, and holds the cut call against no entry", async () => {
    const storage = await project();
    await lessons(storage, ["a", "b", "c"]);
    const resident = new AbortController();
    // As the governed call answers when its signal ends the provider.
    atCall(3, async () => {
      resident.abort();
      return { status: "deferred", reason: "knowledge_cancelled", attempted: true };
    });
    const aborted = { ...context(storage), signal: resident.signal };
    expect(await check(aborted, storage)).toMatchObject({
      calls: 2,
      checked: 1,
      failed: 0,
      due: 2,
      ended: "deferred",
      deferral: "knowledge_cancelled",
    });
    expect(await kept(storage)).toEqual({ judged: 1, failed: 0 });
    // The next pass asks the cut call at once: no failure delays the entry.
    asked.length = 0;
    await check(context(storage), storage);
    expect(asked).toEqual(["b", "b", "a", "a"]);
  });

  it("keeps an answer that arrived before the abort", async () => {
    const storage = await project();
    await lessons(storage, ["a", "b"]);
    const resident = new AbortController();
    atCall(2, async () => {
      resident.abort();
      return undefined;
    });
    const aborted = { ...context(storage), signal: resident.signal };
    expect(await check(aborted, storage)).toMatchObject({
      calls: 2,
      checked: 1,
      ended: "stopped",
    });
  });

  it("has every answer on disk before the next call, so an error loses none of them", async () => {
    const storage = await project();
    await lessons(storage, ["a", "b", "c", "d", "e"]);
    let onDisk: Awaited<ReturnType<typeof kept>> | null = null;
    atCall(8, async () => {
      // What a process killed here would leave behind.
      onDisk = await kept(storage);
      throw new Error("database is locked");
    });
    await expect(check(context(storage), storage)).rejects.toThrow("database is locked");
    expect(onDisk).toEqual({ judged: 4, failed: 0 });
    expect(asked).toEqual(["e", "e", "d", "d", "c", "c", "b"]);
    asked.length = 0;
    await check(context(storage), storage);
    expect(asked).toEqual(["b", "a", "a"]);
  });

  it("ends its real wait between two calls at once when the resident stops", async () => {
    const storage = await project();
    await lessons(storage, ["a"]);
    const resident = new AbortController();
    atCall(1, async () => {
      setImmediate(() => resident.abort());
      return undefined;
    });
    const began = performance.now();
    const stopped = { ...context(storage), signal: resident.signal };
    expect(await checkAgentMemoryAgainstCanon(stopped, storage)).toMatchObject({
      calls: 1,
      ended: "stopped",
    });
    expect(performance.now() - began).toBeLessThan(15_000);
  });
});
