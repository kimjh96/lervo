import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ForgeWaitingCommitment } from "@lervo/repository-knowledge-runtime";
import type { AgentCommitmentResumedEventPayload } from "@lervo/schemas";
import { afterEach, describe, expect, it } from "vitest";

import {
  EventResume,
  RESUME_CHECK_DELAY_MS,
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
  const unavailable: string[] = [];
  const reports: string[] = [];
  const settledSeen: ReadonlySet<string>[] = [];
  let pendingRuns = 0;
  let ids = 0;
  const ports: EventResumePorts = {
    repositoryOf: async (sessionId) => (sessionId === "s1" ? "/repo" : null),
    check: async (_root, settled) => {
      settledSeen.push(settled);
      const next = checks.shift() ?? { status: "idle" };
      if (next instanceof Error) throw next;
      return next;
    },
    deliver: async (_commitment, message, deliveryId) => {
      deliveries.push({ message, deliveryId });
      return delivered;
    },
    record: async (_root, payload) => {
      records.push(payload);
      return recorded;
    },
    recordPending: async () => {
      pendingRuns += 1;
    },
    report: (_root, message) => {
      reports.push(message);
    },
    forgeUnavailable: async (_root, reason) => {
      unavailable.push(reason);
    },
    schedule: (run, delayMs) => {
      timers.push({ run, delayMs });
      return () => undefined;
    },
    newId: () => `delivery-${(ids += 1)}`,
    now: () => new Date("2026-12-01T10:05:00.000Z"),
  };
  const resume = new EventResume(ports);
  /** Runs the next armed timer and waits for its check. */
  const fire = async () => {
    const timer = timers.shift();
    if (timer === undefined) throw new Error("nothing armed");
    timer.run();
    await new Promise((settle) => setTimeout(settle, 0));
    return timer.delayMs;
  };
  return {
    resume,
    timers,
    records,
    deliveries,
    unavailable,
    reports,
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

  it("records nothing for a wait no session could take, and tries it again", async () => {
    const run = harness([checked([merge], false)], false);
    await run.resume.wake("s1");
    await run.fire();
    expect(run.records).toEqual([]);
    expect(run.timers.map((timer) => timer.delayMs)).toEqual([RESUME_CHECK_DELAY_MS]);
  });

  it("names a failed poll once and stops polling the same waits", async () => {
    const failed: ResumeCheck = { status: "failed", reason: "forge_unavailable", pollKey: "k" };
    const run = harness([failed, failed]);
    await run.resume.wake("s1");
    await run.fire();
    await run.resume.wake("s1");
    await run.fire();
    expect(run.unavailable).toEqual(["forge_unavailable"]);
    expect(run.timers).toEqual([]);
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
