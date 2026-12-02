import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ForgeWaitingCommitment } from "@lervo/repository-knowledge-runtime";
import type { AgentCommitmentResumedEventPayload } from "@lervo/schemas";
import { afterEach, describe, expect, it } from "vitest";

import {
  DELIVERY_ATTEMPTS,
  EventResume,
  RESUME_CHECK_DELAY_MS,
  RETRY_LIMIT_MS,
  roomResumeDelivery,
  type EventResumePorts,
  type ResumeCheck,
} from "../src/event-resume.js";
import { recordHostedLaunch, type HostedLaunchRecord } from "../src/hosted-launch-records.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const juno = `agt_${"a".repeat(24)}`;
const conversation = `wsp_${"c".repeat(24)}`;
const merge: ForgeWaitingCommitment = {
  itemId: `memory_${"1".repeat(24)}`,
  agentId: juno,
  workspaceId: conversation,
  subject: "merge/908",
  wait: {
    event: "pr_merged",
    anchor: { kind: "pull_request", repository: "kimjh96/lervo", number: 908 },
    fromAgentId: null,
    conversationId: null,
    since: "2026-12-01T10:00:00.000Z",
  },
};

function harness(
  checks: (ResumeCheck | Error)[],
  delivered = true,
  recorded: "recorded" | "pending" | "unavailable" = "recorded",
) {
  const timers: { run: () => void; delayMs: number }[] = [];
  const records: AgentCommitmentResumedEventPayload[] = [];
  const deliveries: { message: string; deliveryId: string }[] = [];
  const reports: string[] = [];
  const noted: string[][] = [];
  let deliverable = delivered;
  /** The waits the store holds when a retry asks, or null when it cannot be read. */
  let current: ReadonlySet<string> | null = new Set([`${merge.itemId}@${merge.wait.since}`]);
  const settledSeen: ReadonlySet<string>[] = [];
  let checkCalls = 0;
  let pendingRuns = 0;
  let ids = 0;
  /** The harness's clock, which a fired timer moves forward by its delay. */
  let clock = Date.parse("2026-12-01T10:05:00.000Z");
  const ports: EventResumePorts = {
    repositories: async () => ["/repo"],
    repositoryOf: async (sessionId) => (sessionId === "s1" ? "/repo" : null),
    check: async (_root, settled) => {
      checkCalls += 1;
      settledSeen.push(settled);
      const next = checks.shift() ?? { status: "idle" };
      if (next instanceof Error) throw next;
      return next;
    },
    deliver: async (_commitment, message, deliveryId) => {
      deliveries.push({ message, deliveryId });
      return deliverable;
    },
    record: async (_root, payload) => {
      records.push(payload);
      return recorded;
    },
    recordPending: async () => {
      pendingRuns += 1;
    },
    waiting: async () => current,
    noteDeliveryFailed: async (_root, itemIds) => {
      noted.push([...itemIds]);
      return true;
    },
    report: (_root, message) => {
      reports.push(message);
    },
    schedule: (run, delayMs) => {
      timers.push({ run, delayMs });
      return () => undefined;
    },
    newId: () => `delivery-${(ids += 1)}`,
    now: () => new Date(clock),
  };
  const resume = new EventResume(ports);
  /** Runs the next armed timer and waits for its check. */
  const fire = async () => {
    const timer = timers.shift();
    if (timer === undefined) throw new Error("nothing armed");
    clock += timer.delayMs;
    timer.run();
    await new Promise((settle) => setTimeout(settle, 0));
    return timer.delayMs;
  };
  return {
    resume,
    timers,
    records,
    deliveries,
    checkCalls: () => checkCalls,
    reports,
    noted,
    holds: (waits: ReadonlySet<string> | null) => {
      current = waits;
    },
    deliverable: (value: boolean) => {
      deliverable = value;
    },
    settledSeen,
    pendingRuns: () => pendingRuns,
    fire,
  };
}

const checked = (ended: ForgeWaitingCommitment[], polling: boolean): ResumeCheck => ({
  status: "checked",
  ended,
  settled: new Set(),
  polling,
});

describe("event resume (ADR-0696 part 2)", () => {
  it("delivers an ended wait to its holder, then records it with the delivery's ID", async () => {
    const run = harness([checked([merge], false)]);
    await run.resume.wake("s1");
    expect(await run.fire()).toBe(0);
    expect(run.deliveries).toEqual([
      {
        message: expect.stringContaining('"merge/908" waited on pr_merged of kimjh96/lervo#908'),
        deliveryId: "delivery-1",
      },
    ]);
    expect(run.records).toEqual([
      {
        agentId: juno,
        itemId: merge.itemId,
        event: "pr_merged",
        anchor: { kind: "pull_request", repository: "kimjh96/lervo", number: 908 },
        fromAgentId: null,
        conversationId: null,
        deliveryId: "delivery-1",
        occurredAt: "2026-12-01T10:05:00.000Z",
      },
    ]);
    // Nothing left that a poll can change: no next check is armed.
    expect(run.timers).toEqual([]);
  });

  it("never delivers a wait again after its record failed, and reports the failure", async () => {
    // The first round ends the wait; its record waits in the pending marker. The next round's
    // check is still told the wait was delivered, and the same ended wait is not delivered again.
    const run = harness([checked([merge], true), checked([merge], false)], true, "pending");
    await run.resume.wake("s1");
    await run.fire();
    expect(run.deliveries).toHaveLength(1);
    expect(run.reports).toEqual([
      `agent.commitment.resumed for ${merge.itemId} was not recorded (pending)`,
    ]);
    await run.fire();
    expect(run.deliveries).toHaveLength(1);
    expect(run.settledSeen.at(-1)).toEqual(new Set([`${merge.itemId}@${merge.wait.since}`]));
    // Each round records what an earlier one could not before it decides anything.
    expect(run.pendingRuns()).toBe(2);
  });

  it("reports a repository whose check failed once, and drops it", async () => {
    const run = harness([new Error("store cannot open"), new Error("store cannot open")]);
    await run.resume.wake("s1");
    await run.fire();
    await run.resume.wake("s1");
    await run.fire();
    expect(run.reports).toEqual(["could not check the commitment waits: Error: store cannot open"]);
    expect(run.timers).toEqual([]);
  });

  it("checks again in a minute while a wait can still change, and stops when none can", async () => {
    const run = harness([checked([], true), checked([], false)]);
    await run.resume.wake("s1");
    await run.fire();
    expect(await run.fire()).toBe(RESUME_CHECK_DELAY_MS);
    expect(run.timers).toEqual([]);
  });

  it("retries a wait no session could take without polling it again, and reports it", async () => {
    const run = harness([checked([merge], false)], false);
    await run.resume.wake("s1");
    await run.fire();
    expect(run.records).toEqual([]);
    expect(run.reports).toEqual([`could not deliver ${merge.itemId}; trying again later`]);
    // The delivery is tried again on its own; the repository is not polled for it.
    expect(await run.fire()).toBe(RESUME_CHECK_DELAY_MS);
    expect(run.deliveries).toHaveLength(2);
    expect(run.checkCalls()).toBe(1);
    expect(run.timers.map((timer) => timer.delayMs)).toEqual([2 * RESUME_CHECK_DELAY_MS]);
  });

  it("raises delivery_failed past the bound, keeps trying, and clears it once a session takes it", async () => {
    const run = harness([checked([merge], false)], false);
    await run.resume.wake("s1");
    await run.fire();
    for (let attempt = 1; attempt < DELIVERY_ATTEMPTS; attempt++) await run.fire();
    expect(run.deliveries).toHaveLength(DELIVERY_ATTEMPTS);
    expect(run.noted).toEqual([[merge.itemId]]);
    expect(run.reports.at(-1)).toContain("raising delivery_failed");
    // Not dropped: it is tried again every 15 minutes, still under the owner's record.
    expect(run.timers.map((timer) => timer.delayMs)).toEqual([RETRY_LIMIT_MS]);
    run.deliverable(true);
    await run.fire();
    expect(run.deliveries).toHaveLength(DELIVERY_ATTEMPTS + 1);
    expect(run.records).toHaveLength(1);
    expect(run.noted.at(-1)).toEqual([]);
    expect(run.checkCalls()).toBe(1);
  });

  it("drops a resume whose wait its holder closed or changed, and clears the owner's record", async () => {
    const run = harness([checked([merge], false)], false);
    await run.resume.wake("s1");
    await run.fire();
    for (let attempt = 1; attempt < DELIVERY_ATTEMPTS; attempt++) await run.fire();
    expect(run.noted).toEqual([[merge.itemId]]);
    // A store that cannot be read drops nothing: the retry is delivered as before.
    run.holds(null);
    await run.fire();
    expect(run.deliveries).toHaveLength(DELIVERY_ATTEMPTS + 1);
    // The holder closed or changed the commitment: no stale line, and the record clears.
    run.holds(new Set());
    await run.fire();
    expect(run.deliveries).toHaveLength(DELIVERY_ATTEMPTS + 1);
    expect(run.noted.at(-1)).toEqual([]);
    expect(run.records).toEqual([]);
    expect(run.timers).toEqual([]);
  });

  it("reports every failed poll and tries again, backing off, up to every 15 minutes", async () => {
    const failed: ResumeCheck = { status: "failed", reason: "forge_unreachable", pollKey: "k" };
    const run = harness([failed, failed, failed, failed, failed, failed, checked([merge], false)]);
    await run.resume.wake("s1");
    const delays: number[] = [];
    await run.fire();
    for (let round = 0; round < 6; round += 1) delays.push(await run.fire());
    expect(delays.map((delay) => delay / RESUME_CHECK_DELAY_MS)).toEqual([1, 2, 4, 8, 15, 15]);
    expect(run.reports.filter((line) => line.includes("forge_unreachable"))).toHaveLength(6);
    // The poll that answers ends the wait.
    expect(run.deliveries).toHaveLength(1);
  });

  it("never delivers a wait again after its record failed, and reports the failure", async () => {
    // The first round ends the wait; its record waits in the pending marker. The next round's
    // check is still told the wait was delivered, and the same ended wait is not delivered again.
    const run = harness([checked([merge], true), checked([merge], false)], true, "pending");
    await run.resume.wake("s1");
    await run.fire();
    expect(run.deliveries).toHaveLength(1);
    expect(run.reports).toEqual([
      `agent.commitment.resumed for ${merge.itemId} was not recorded (pending)`,
    ]);
    await run.fire();
    expect(run.deliveries).toHaveLength(1);
    expect(run.settledSeen.at(-1)).toEqual(new Set([`${merge.itemId}@${merge.wait.since}`]));
    // Each round records what an earlier one could not before it decides anything.
    expect(run.pendingRuns()).toBe(2);
  });

  it("reports a repository whose check failed once, and drops it", async () => {
    const run = harness([new Error("store cannot open"), new Error("store cannot open")]);
    await run.resume.wake("s1");
    await run.fire();
    await run.resume.wake("s1");
    await run.fire();
    expect(run.reports).toEqual(["could not check the commitment waits: Error: store cannot open"]);
    expect(run.timers).toEqual([]);
  });

  it("checks again in a minute while a wait can still change, and stops when none can", async () => {
    const run = harness([checked([], true), checked([], false)]);
    await run.resume.wake("s1");
    await run.fire();
    expect(await run.fire()).toBe(RESUME_CHECK_DELAY_MS);
    expect(run.timers).toEqual([]);
  });

  it("waits for the waits to change only when the forge cannot be used at all", async () => {
    const failed: ResumeCheck = { status: "failed", reason: "forge_unavailable", pollKey: "k" };
    const run = harness([failed]);
    await run.resume.wake("s1");
    await run.fire();
    expect(run.reports).toEqual(["the forge poll failed (forge_unavailable)"]);
    expect(run.timers).toEqual([]);
  });

  it("checks every repository on the host when the resident starts", async () => {
    const run = harness([checked([merge], false)]);
    await run.resume.start();
    await run.fire();
    expect(run.deliveries).toHaveLength(1);
  });

  it("checks again at once for a turn that ended while a check ran", async () => {
    const run = harness([checked([], false)]);
    await run.resume.wake("s1");
    const timer = run.timers.shift()!;
    timer.run();
    // Another turn ends while the check runs.
    await run.resume.wake("s1");
    await new Promise((settle) => setTimeout(settle, 0));
    expect(run.timers.map((armed) => armed.delayMs)).toEqual([0]);
  });

  it("ignores a session whose repository the room does not know", async () => {
    const run = harness([]);
    await run.resume.wake("unknown");
    expect(run.timers).toEqual([]);
  });
});

describe("event resume's delivery", () => {
  async function launches(records: HostedLaunchRecord[]): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "lervo-resume-delivery-"));
    roots.push(root);
    const path = join(root, "hosted-launches.json");
    for (const record of records) await recordHostedLaunch(path, record);
    return path;
  }
  const launch = (sessionId: string, workspaceId: string, index: number): HostedLaunchRecord => ({
    schemaVersion: 1,
    workspaceId,
    sessionId,
    provider: "claude",
    projectId: "prj_0123456789abcdef",
    branch: `lervo/work-${index}`,
    conversationMode: "native",
    argumentDigest: `sha256:${"a".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: new Date(index * 1000).toISOString(),
    agentId: juno,
  });

  it("goes to the holder's session in the commitment's conversation that works now", async () => {
    const path = await launches([launch("old", conversation, 1), launch("new", conversation, 2)]);
    const sent: string[] = [];
    const deliver = roomResumeDelivery(
      {
        working: (_workspace, _agent, sessions) => (sessions.includes("old") ? "old" : null),
        fromLervo: (sessionId) => {
          sent.push(sessionId);
          return true;
        },
      },
      path,
    );
    expect(await deliver(merge, "line", "d1")).toBe(true);
    expect(sent).toEqual(["old"]);
  });

  it("falls back to the agent's newest session elsewhere when the conversation has none", async () => {
    const other = `wsp_${"d".repeat(24)}`;
    const path = await launches([launch("elsewhere", other, 1)]);
    const sent: string[] = [];
    const deliver = roomResumeDelivery(
      {
        working: () => null,
        fromLervo: (sessionId) => {
          sent.push(sessionId);
          return true;
        },
      },
      path,
    );
    expect(await deliver(merge, "line", "d1")).toBe(true);
    expect(sent).toEqual(["elsewhere"]);
    expect(
      await roomResumeDelivery({ working: () => null, fromLervo: () => true }, await launches([]))(
        merge,
        "line",
        "d2",
      ),
    ).toBe(false);
  });
});
