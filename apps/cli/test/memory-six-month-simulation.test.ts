import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { readEffectNotices } from "@lervo/project";
import {
  openKnowledgeStoreStorage,
  openProjectStorage,
  type KnowledgeStoreStorage,
} from "@lervo/project-storage";
import {
  AGENT_MEMORY_START_SHARE,
  KNOWLEDGE_ACTION_CHARACTERS,
  KNOWLEDGE_SESSION_START_CHARACTERS,
  serializeAgentMemoryEntry,
  sha256,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";
import {
  acknowledgeKnowledge,
  checkMemoryGrowth,
  readAgentMemory,
  readKnowledgeStore,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The resident's daily step, which its memory cycle runs, and the session count that retires an
// unused entry: the package names neither outside.
import { checkAgentMemoryAnchors } from "../../../packages/repository-knowledge-runtime/src/agent-memory-anchor-cycle.js";
import { AGENT_MEMORY_UNUSED_SESSIONS } from "../../../packages/repository-knowledge-runtime/src/agent-memory-unused.js";
import { runAgentMemoryCommand } from "../src/agent-memory-command.js";
import { CommandFailure } from "../src/command-error-output.js";
import { deliverTerminalKnowledge } from "../src/terminal-knowledge-delivery.js";
import { readTerminalKnowledgeSession } from "../src/terminal-knowledge-session.js";
import type { CliIo } from "../src/types.js";
import type { WorkCaller } from "../src/work-caller.js";
import { parseWorkArguments } from "../src/work-command-arguments.js";
import { checkLearnedFirst, learnedLine } from "../src/work-learned-command.js";
import { repository } from "./knowledge-delivery-fixture.js";
import { SimulationWorld, type SimulatedAgent, type Work } from "./memory-simulation-world.js";

/** What the run shares with the mocks below, which vitest hoists above every import. */
const shared = vi.hoisted(() => ({
  /** The files the current session's work touches, which its start ranks lessons by. */
  workPaths: [] as string[],
  /** The agent and session a `lervo agent memory record` runs as. */
  caller: null as unknown,
  /** Memory selection time of the current hook: its read and every call's choice. */
  current: null as null | { wall: number; cpu: number },
  /** Per hook: its memory selection's time, and the whole hook's wall time. */
  selections: [] as { day: number; start: boolean; wall: number; cpu: number; hook: number }[],
  /** The provider session the current hook delivers to. */
  session: "",
  deliveries: [] as {
    at: number;
    session: string;
    start: boolean;
    limit: number;
    characters: number;
    itemIds: string[];
    /** The entries delivered as text, which alone count toward retiring one unused. */
    texts: string[];
  }[],
  day: 0,
}));

// The session's own work paths stand in for its worktree's changes against `main`.
vi.mock("../src/session-work-paths.js", async (original) => ({
  ...(await original<typeof import("../src/session-work-paths.js")>()),
  sessionWorkPaths: async () => shared.workPaths,
}));

// A launched session's record names its agent; the simulated sessions are never launched.
vi.mock("../src/agent-memory-caller.js", async (original) => ({
  ...(await original<typeof import("../src/agent-memory-caller.js")>()),
  callerAgent: async () => shared.caller,
}));

// Memory selection as the report measures it: the hook's read of the session's memory and each
// call's choice, in wall and CPU time, and every delivery's memory characters against its room.
vi.mock("../src/terminal-memory-delivery.js", async (original) => {
  const actual = await original<typeof import("../src/terminal-memory-delivery.js")>();
  const timed = <T>(work: () => T): T => {
    const wall = performance.now();
    const cpu = process.cpuUsage();
    const done = (value: T) => {
      const spent = process.cpuUsage(cpu);
      shared.current ??= { wall: 0, cpu: 0 };
      shared.current.wall += performance.now() - wall;
      shared.current.cpu += (spent.user + spent.system) / 1000;
      return value;
    };
    const value = work();
    return value instanceof Promise ? (value.then(done) as T) : done(value);
  };
  return {
    ...actual,
    readSessionMemory: (input: Parameters<typeof actual.readSessionMemory>[0]) =>
      timed(() => actual.readSessionMemory(input)),
    memoryForTrigger: (...args: Parameters<typeof actual.memoryForTrigger>) => {
      const chosen = timed(() => actual.memoryForTrigger(...args));
      if (chosen !== null && chosen.loadedMemory.length > 0)
        shared.deliveries.push({
          at: Date.now(),
          session: shared.session,
          start: args[1].kind === "session_start",
          limit: args[2].characterLimit,
          characters: chosen.text.length,
          itemIds: chosen.loadedMemory.map((load) => load.itemId),
          texts: chosen.loadedMemory
            .filter((load) => load.form === "text")
            .map((load) => load.itemId),
        });
      return chosen;
    },
  };
});

/**
 * How long the run is. CI runs every simulated day at a lower rate of work; the owner's run, with
 * LERVO_MEMORY_SIMULATION=full, the rate of the specification: about 15 works a day in 3 sessions.
 */
const FULL = process.env.LERVO_MEMORY_SIMULATION === "full";
const RATE = {
  agents: 9,
  // Six months at either rate: the level-off check compares week 8 with weeks 18 to 26.
  days: 182,
  sessionsPerDay: FULL ? 3 : 1,
  worksPerSession: FULL ? 5 : 3,
};
const SEED = Number(process.env.LERVO_MEMORY_SIMULATION_SEED ?? 7);

// Commands stamp what they write with the clock, so the clock is the simulated one. It still moves
// on its own between two settings, so no wait on it stalls.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
});

const live = (entry: AgentMemoryEntry) =>
  (entry.dormant ?? null) === null && entry.level === "agent";

type Store = KnowledgeStoreStorage;

interface Run {
  /** Per agent, live entries at the end of each week. */
  weeks: { entries: number; bytes: number }[][];
  growthNotices: Set<string>;
  /** When each entry a later decision reversed stopped being delivered. */
  superseded: Map<string, number>;
  refusals: string[];
  /** Lessons a paths-only refusal sent back to name their area's lesson (pli_c82764ba). */
  namedArea: number;
  /** How each lesson was kept, by the first words of its reply. */
  kept: Map<string, number>;
  /** Lessons kept beside a text the session had not seen, which the agent then wrote as one. */
  merges: number;
  coldOpens: { day: number; versions: number; wall: number }[];
}

/** The simulated session, as `lervo work` and `lervo agent memory record` know their caller. */
function enter(agent: SimulatedAgent, providerSessionId: string, now: Date): WorkCaller {
  vi.setSystemTime(now);
  const session = { provider: "claude" as const, providerSessionId };
  shared.caller = {
    agent: { agentId: agent.agentId, conversationId: agent.workspaceId },
    session,
  };
  return {
    agent: { agentId: agent.agentId, workspaceId: agent.workspaceId },
    sessionDigest: sha256(`claude\0${providerSessionId}`),
    session,
  } as unknown as WorkCaller;
}

/** `lervo agent memory record`, as the agent runs it; the reply's JSON, or a refusal noted. */
async function record(
  root: string,
  args: readonly string[],
  run: Run,
): Promise<{ itemId: string; supersedes?: { outcome: string } } | null> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    cwd: root,
    stdout: (message) => stdout.push(message),
    stderr: (message) => stderr.push(message),
  };
  if ((await runAgentMemoryCommand(["record", ...args, "--json"], io, {})) !== 0) {
    run.refusals.push(stderr.join(""));
    return null;
  }
  return JSON.parse(stdout.join("")) as { itemId: string };
}

/**
 * `lervo work done --learned`: the lesson is checked first, and a refused one shows the text it
 * would replace, so the same command run again keeps it. When the reply keeps an earlier text
 * beside the lesson and asks for them as one, the agent writes them as one.
 */
async function learned(
  root: string,
  store: Store,
  world: SimulationWorld,
  work: Work,
  providerSessionId: string,
  text: string,
  run: Run,
  now: Date,
): Promise<void> {
  const caller = enter(work.agent, providerSessionId, now);
  const project = await openProjectStorage(root);
  let line: string;
  // The paths of each entry before the lesson, to say why one is kept beside (pli_6e248d61).
  const before = new Map<string, readonly string[]>();
  try {
    const context = { storage: project, caller, now };
    const roots = { evidenceRoot: root, executionRoot: root };
    const itemId = `pli_${sha256(`${providerSessionId}${now.toISOString()}`).slice(7, 31)}`;
    const record = { itemId, title: "Simulated work", doneWhen: "It is finished" } as never;
    const command = [
      "done",
      "--learned",
      text,
      ...work.files.flatMap((file) => ["--learned-path", file]),
    ];
    let { values } = parseWorkArguments(command);
    for (let attempt = 0; ; attempt += 1)
      try {
        await checkLearnedFirst(context, roots, record, values);
        break;
      } catch (error) {
        // In this world an area is one topic, so an agent told that its area's lesson is on other
        // files names that lesson, as the refusal says (pli_c82764ba).
        const area = /--learned-subject (\S+) to write that lesson/u.exec(String(error))?.[1];
        if (error instanceof CommandFailure && attempt === 0 && area !== undefined) {
          ({ values } = parseWorkArguments([...command, "--learned-subject", area]));
          run.namedArea += 1;
          continue;
        }
        if (!(error instanceof CommandFailure) || attempt > 0) {
          run.refusals.push(String(error));
          return;
        }
      }
    for (const { itemId, entry } of (await readAgentMemory(store, work.agent.agentId)).entries)
      before.set(itemId, entry.scope.paths);
    line = await learnedLine(context, roots, record, values);
  } finally {
    await project.close();
  }
  if (text === "none") return;
  const first = line.split("\n")[0]!;
  const kind = first.replace(/ ".*$/u, "");
  run.kept.set(kind, (run.kept.get(kind) ?? 0) + 1);
  if (!first.startsWith("Kept")) run.refusals.push(line);
  if (kind !== "Kept what you learned in your lesson") return;
  const itemId = /\((memory_[0-9a-f]+)\)/u.exec(first)?.[1];
  // A lesson is kept beside an earlier text only when its session never got that text (ADR-0726
  // decision 5). The subject is the work's directory, but a text is delivered on a read of a path
  // in its scope, so a session whose work read none of them writes the subject unseen
  // (pli_6e248d61). Without retirement no hook runs, and no text reaches any session.
  expect(
    shared.deliveries.some(
      (delivery) => delivery.session === providerSessionId && delivery.texts.includes(itemId!),
    ),
    first,
  ).toBe(false);
  if (shared.session === providerSessionId)
    expect(
      work.files.filter((file) => before.get(itemId!)?.includes(file)),
      first,
    ).toEqual([]);
  const stored = (await readAgentMemory(store, work.agent.agentId)).entries.find(
    (candidate) => candidate.itemId === itemId,
  );
  expect(stored, first).toBeDefined();
  const { entry } = stored!;
  const merged = await record(
    root,
    [
      "--kind",
      entry.kind,
      "--subject",
      entry.subject,
      "--text",
      world.lesson(Math.min(400, entry.text.length + 60)),
      ...entry.scope.paths.flatMap((path) => ["--path", path]),
    ],
    run,
  );
  if (merged !== null) run.merges += 1;
}

/** `lervo agent memory record --supersedes`: a new decision that reverses the agent's last one. */
async function decide(
  root: string,
  store: Store,
  world: SimulationWorld,
  agent: SimulatedAgent,
  providerSessionId: string,
  run: Run,
  now: Date,
): Promise<void> {
  const path = await world.choose(agent);
  enter(agent, providerSessionId, now);
  const earlier = (await readAgentMemory(store, agent.agentId)).entries.find(
    ({ entry }) =>
      live(entry) && entry.subject === `p${agent.index}/choice-${agent.choices.length - 2}`,
  );
  const recorded = await record(
    root,
    [
      "--kind",
      "decision",
      "--subject",
      `p${agent.index}/choice-${agent.choices.length - 1}`,
      "--text",
      world.lesson(160),
      "--path",
      path,
      ...(earlier === undefined ? [] : ["--supersedes", earlier.itemId]),
    ],
    run,
  );
  if (earlier === undefined || recorded === null) return;
  expect(recorded.supersedes?.outcome).toBe("superseded");
  run.superseded.set(earlier.itemId, now.getTime());
}

/** One delivery through the real hook path, at `now`. */
async function deliver(
  root: string,
  agent: SimulatedAgent,
  providerSessionId: string,
  calls: Parameters<typeof deliverTerminalKnowledge>[0]["calls"],
  now: Date,
): Promise<void> {
  vi.setSystemTime(now);
  startSelection();
  shared.session = providerSessionId;
  // Every hook opens the store and closes it, as the context server's lanes do for each request.
  const hook = performance.now();
  await deliverTerminalKnowledge({
    evidenceRoot: root,
    executionRoot: root,
    provider: "claude",
    providerSessionId,
    calls,
    characterLimit:
      calls[0]!.kind === "session_start"
        ? KNOWLEDGE_SESSION_START_CHARACTERS
        : KNOWLEDGE_ACTION_CHARACTERS,
    occasion: `${providerSessionId}:${now.toISOString()}`,
    agentId: agent.agentId,
    conversationId: agent.workspaceId,
    deadlineMs: Number.POSITIVE_INFINITY,
    now,
  });
  if (shared.current !== null)
    shared.selections.push({
      day: shared.day,
      start: calls[0]!.kind === "session_start",
      ...shared.current,
      hook: performance.now() - hook,
    });
}

/**
 * Starts timing a hook's memory selection, which the mocks add to while the hook runs. A call, not an
 * assignment, so the type checker does not read `shared.current` as still null after the hook.
 */
function startSelection(): void {
  shared.current = null;
}

/** The session acknowledges the texts it was given that changed what it did. */
async function acknowledge(
  store: Store,
  root: string,
  world: SimulationWorld,
  agent: SimulatedAgent,
  providerSessionId: string,
  now: Date,
): Promise<void> {
  vi.setSystemTime(now);
  const { delivered } = await readTerminalKnowledgeSession(root, "claude", providerSessionId);
  const texts = new Set(
    Object.entries(delivered)
      .filter(([, hash]) => hash.startsWith("sha256:"))
      .map(([itemId]) => itemId),
  );
  const applied = (await readAgentMemory(store, agent.agentId)).entries
    .filter(
      (stored) => texts.has(stored.itemId) && world.usefulSubject(agent, stored.entry.subject),
    )
    .map((stored) => stored.itemId);
  if (applied.length === 0) return;
  const ledger = readKnowledgeStore(store);
  await acknowledgeKnowledge(store, {
    sessionDigest: sha256(providerSessionId),
    agentId: agent.agentId,
    version: ledger.version,
    appliedRuleIds: [],
    checkoutRuleSetDigest: ledger.ruleSetDigest,
    checkoutRules: [],
    appliedMemoryIds: applied,
    now,
  });
}

const executeFile = promisify(execFile);
const CLI = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * A fresh process's open of the store and first read of its memory, as a command or a hook the
 * context server did not serve pays it. It runs in a child process, since this process keeps each
 * store's fold across opens as the context server does.
 */
async function coldOpen(root: string): Promise<{ versions: number; wall: number }> {
  const script = `
    import { openKnowledgeStoreStorage } from "@lervo/project-storage";
    import { readAgentMemory, readKnowledgeStore } from "@lervo/repository-knowledge-runtime";
    const started = performance.now();
    const store = await openKnowledgeStoreStorage(process.argv[1]);
    const versions = readKnowledgeStore(store).version;
    await readAgentMemory(store, null);
    const wall = performance.now() - started;
    await store.close();
    process.stdout.write(JSON.stringify({ versions, wall }));`;
  const { stdout } = await executeFile(
    process.execPath,
    ["--input-type=module", "-e", script, root],
    {
      cwd: CLI,
    },
  );
  return JSON.parse(stdout) as { versions: number; wall: number };
}

/** Live entries and their bytes, per agent, at the end of a week. */
async function sampleWeek(store: Store, world: SimulationWorld, run: Run): Promise<void> {
  const entries = (await readAgentMemory(store, null)).entries;
  for (const agent of world.agents) {
    const own = entries.filter(({ entry }) => entry.agentId === agent.agentId && live(entry));
    run.weeks[agent.index]!.push({
      entries: own.length,
      bytes: own.reduce((sum, { entry }) => sum + serializeAgentMemoryEntry(entry).byteLength, 0),
    });
  }
}

/**
 * Six simulated months. With `retirement`, every session is delivered its memory and acknowledges
 * what helped, and the resident runs its daily step; without it, agents only write, and the
 * resident only samples growth, as if no entry could ever rest.
 */
async function simulate(
  retirement: boolean,
): Promise<{ run: Run; world: SimulationWorld; store: Store }> {
  const root = await repository(23);
  const world = new SimulationWorld(root, SEED, RATE.agents);
  await world.seed();
  const store = (await openKnowledgeStoreStorage(root)) as Store;
  const run: Run = {
    weeks: world.agents.map(() => []),
    growthNotices: new Set(),
    superseded: new Map(),
    refusals: [],
    namedArea: 0,
    kept: new Map(),
    merges: 0,
    coldOpens: [],
  };
  for (let day = 0; day < RATE.days; day += 1) {
    shared.day = day;
    if (day > 0 && day % 7 === 0) await world.churn();
    for (const agent of world.agents)
      for (let session = 0; session < RATE.sessionsPerDay; session += 1) {
        const id = `sim-${retirement ? "on" : "off"}-a${agent.index}-d${day}-s${session}`;
        let minute = 9 * 60 + session * 240 + agent.index;
        // Every two weeks the agent's first session reverses its last decision.
        if (session === 0 && day % 14 === agent.index % 14)
          await decide(root, store, world, agent, id, run, world.at(day, minute));
        const works = Array.from({ length: RATE.worksPerSession }, () => world.work(agent));
        shared.workPaths = [...new Set(works.flatMap((work) => work.files))];
        if (retirement)
          await deliver(root, agent, id, [{ kind: "session_start" }], world.at(day, minute + 1));
        for (const work of works) {
          minute += 20;
          const now = world.at(day, minute);
          if (retirement)
            await deliver(
              root,
              agent,
              id,
              [{ kind: "read", paths: work.files.map((file) => resolve(root, file)) }],
              now,
            );
          // A useful area keeps teaching; a useless one is said once, then nothing more.
          const area = work.area;
          const says = area !== null && (area.useful ? world.next() < 0.35 : area.lessons === 0);
          if (says) area.lessons += 1;
          const text = says ? world.lesson(80 + Math.floor(world.next() * 320)) : "none";
          await learned(root, store, world, work, id, text, run, world.at(day, minute + 10));
        }
        if (retirement)
          await acknowledge(store, root, world, agent, id, world.at(day, minute + 15));
      }
    const evening = world.at(day, 23 * 60);
    vi.setSystemTime(evening);
    if (retirement) {
      const project = await openProjectStorage(root);
      try {
        await checkAgentMemoryAnchors({
          root,
          store,
          storage: project,
          readPlanLedger: () => {
            throw new Error("No simulated entry has a plan anchor.");
          },
          now: evening,
          unkept: (step, why) => {
            throw new Error(`${step} was not kept: ${why}`);
          },
        });
      } finally {
        await project.close();
      }
    } else await checkMemoryGrowth({ root, store, now: evening });
    for (const notice of await readEffectNotices(root))
      if (notice.effect === "agent_memory_growing") run.growthNotices.add(notice.noticeId);
    if (day % 7 === 6) await sampleWeek(store, world, run);
    if (retirement && day % 30 === 29) run.coldOpens.push({ day, ...(await coldOpen(root)) });
  }
  return { run, world, store };
}

const percentile = (values: readonly number[], share: number) => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;
};

/** What the specification's "Simulated long use" reports, written where the owner's run asks. */
async function writeReport(run: Run, store: Store): Promise<void> {
  const path = process.env.LERVO_MEMORY_SIMULATION_REPORT;
  if (path === undefined) return;
  const months = [...new Set(shared.selections.map(({ day }) => Math.floor(day / 30)))];
  const report = {
    rate: RATE,
    seed: SEED,
    versions: readKnowledgeStore(store).version,
    weeks: run.weeks,
    selection: months.map((month) => {
      const chosen = shared.selections.filter(({ day }) => Math.floor(day / 30) === month);
      return {
        month: month + 1,
        hooks: chosen.length,
        wallP95: percentile(
          chosen.map(({ wall }) => wall),
          0.95,
        ),
        cpuP95: percentile(
          chosen.map(({ cpu }) => cpu),
          0.95,
        ),
        // A session start's memory selection, and its whole hook: the store's open, the rules'
        // read, and the delivery's record besides the selection.
        startWallP95: percentile(
          chosen.filter(({ start }) => start).map(({ wall }) => wall),
          0.95,
        ),
        startHookWallP95: percentile(
          chosen.filter(({ start }) => start).map(({ hook }) => hook),
          0.95,
        ),
      };
    }),
    coldOpens: run.coldOpens,
    deliveries: shared.deliveries.length,
    largestStart: Math.max(0, ...shared.deliveries.filter((d) => d.start).map((d) => d.characters)),
    largestAction: Math.max(
      0,
      ...shared.deliveries.filter((d) => !d.start).map((d) => d.characters),
    ),
    kept: Object.fromEntries(run.kept),
    merges: run.merges,
    namedArea: run.namedArea,
    superseded: run.superseded.size,
    growthNotices: [...run.growthNotices],
  };
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`);
}

// ADR-0726, "Simulated long use": six months of 9 agents through the real `--learned` capture,
// `lervo agent memory record`, hook delivery, acknowledgement, and the resident's daily step.
it(
  "keeps each agent's memory level over six months, within its share, and retires only what does not help",
  async () => {
    const { run, world, store } = await simulate(true);
    await writeReport(run, store);
    const entries = (await readAgentMemory(store, null)).entries;

    expect(run.refusals).toEqual([]);
    // Lessons on another file of an area reached its lesson only by naming it.
    expect(run.namedArea).toBeGreaterThan(0);
    // Live entries level off: the last two months add a small fraction of what the first two did.
    const total = (week: number) =>
      run.weeks.reduce((sum, weeks) => sum + weeks[week - 1]!.entries, 0);
    expect(total(8)).toBeGreaterThan(0);
    expect(total(26) - total(18)).toBeLessThanOrEqual(total(8) / 4);
    // Every delivery stays within its room, and a session start within memory's share.
    expect(shared.deliveries.length).toBeGreaterThan(0);
    for (const delivery of shared.deliveries) {
      expect(delivery.characters).toBeLessThanOrEqual(delivery.limit);
      if (delivery.start) expect(delivery.characters).toBeLessThanOrEqual(AGENT_MEMORY_START_SHARE);
    }
    // Memory selection's CPU time stays within its 20 ms p95 target in the last month, at the
    // largest store. Its wall time is reported, not asserted: it moves with the host's load.
    const lastMonth = shared.selections.filter(({ day }) => day >= RATE.days - 30);
    expect(lastMonth.length).toBeGreaterThan(0);
    expect(
      percentile(
        lastMonth.map(({ cpu }) => cpu),
        0.95,
      ),
    ).toBeLessThanOrEqual(20);
    // No entry is delivered once a later decision reversed it.
    expect(run.superseded.size).toBeGreaterThan(0);
    for (const delivery of shared.deliveries)
      for (const itemId of delivery.itemIds) {
        const reversed = run.superseded.get(itemId);
        expect(reversed === undefined || delivery.at < reversed, itemId).toBe(true);
      }
    // Every useful lesson in a live area is live. A useless one rests, saying why, once its text
    // reached the sessions an unused entry is given; one said too late to reach them all is live.
    const reached = (itemId: string, since: string) =>
      new Set(
        shared.deliveries
          .filter((delivery) => delivery.at >= Date.parse(since) && delivery.texts.includes(itemId))
          .map((delivery) => delivery.session),
      ).size;
    let rested = 0;
    for (const agent of world.agents)
      for (const area of agent.areas.filter((candidate) => candidate.lessons > 0)) {
        const stored = entries.find(
          ({ entry }) => entry.agentId === agent.agentId && entry.subject === area.directory,
        );
        expect(stored, area.directory).toBeDefined();
        const dormant = stored!.entry.dormant ?? null;
        if (area.useful && area.alive) expect(dormant, area.directory).toBeNull();
        else if (area.alive && dormant === null)
          expect(reached(stored!.itemId, stored!.entry.recordedAt), area.directory).toBeLessThan(
            AGENT_MEMORY_UNUSED_SESSIONS,
          );
        else if (area.alive) expect(dormant?.reason, area.directory).toBe("unused");
        else expect(["unused", "paths_gone"], area.directory).toContain(dormant?.reason);
        if (dormant?.reason === "unused") rested += 1;
      }
    expect(rested).toBeGreaterThan(0);
    // The normal run names no agent as growing.
    expect(run.growthNotices).toEqual(new Set());
  },
  FULL ? 4 * 3_600_000 : 900_000,
);

it(
  "names a growing agent when the ways out are switched off",
  async () => {
    const { run } = await simulate(false);
    expect(run.refusals).toEqual([]);
    expect(run.growthNotices.size).toBeGreaterThan(0);
  },
  FULL ? 3_600_000 : 900_000,
);
