// A check a gate decided and published whose record the knowledge store refused (pli_6de1981d):
// the checkout keeps it whole, and the next Lervo call there records it as it was decided.
import { access, readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { knowledgeStoreDirectoryOf } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import {
  knowledgeGateCheckRecord,
  LOCAL_KNOWLEDGE_VERSION_VERIFICATION,
} from "../src/knowledge-action-gate.js";
import { checkKnowledgeAction } from "../src/knowledge-gate-check.js";
import { gateMarkerReplayNotice } from "../src/knowledge-gate-marker-replay.js";
import type { CheckClaim, CheckClaimOwner, CheckDecision } from "../src/knowledge-late-check.js";
import { keptCheckNotice } from "../src/knowledge-unrecorded-check.js";
import { repository, sessionStart, storeEvents } from "./knowledge-delivery-fixture.js";

const agentId = `agt_${"d".repeat(24)}`;
const session = "session-1";
const decidedAt = new Date("2026-12-01T09:00:00.000Z");
const nextCallAt = new Date("2026-12-01T09:05:00.000Z");
const CHECK_ID = "lervo-gate.AbCdEf0123";
/** The Git hook's watchdog acts on a published decision two seconds into its gate. */
const HOOK_DEADLINE_MS = 2_000;

const agentEnvironment = () => ({
  LERVO_USER_STATE_DIRECTORY: process.env.LERVO_USER_STATE_DIRECTORY!,
  CLAUDE_CODE_SESSION_ID: session,
});
const checks = (root: string) => storeEvents(root, "knowledge.action.checked");
const marker = (root: string) => resolve(root, ".git/lervo/unrecorded-checks");
const aside = (root: string) => resolve(root, ".git/lervo/unrecorded-checks-unreadable");

async function launched(): Promise<void> {
  await recordHostedLaunch(hostedLaunchRecordsPath(), {
    schemaVersion: 1,
    workspaceId: `wsp_${"e".repeat(24)}`,
    sessionId: session,
    provider: "claude",
    projectId: "prj_knowledgedeliv1",
    branch: "lervo/enforcement",
    conversationMode: "cli",
    argumentDigest: sha256("arguments"),
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: "2026-12-01T08:00:00.000Z",
    agentId,
  });
}

/**
 * A claim the hook settles as `owner` that, once the gate has published its decision, takes the
 * store's write lock, so the gate's record waits out SQLite's busy timeout and fails. `release`
 * lets the next call write.
 */
async function claimThatLocksTheStore(root: string, owner: CheckClaimOwner) {
  const database = new DatabaseSync(join(await knowledgeStoreDirectoryOf(root), "events.sqlite"));
  let published: CheckDecision["outcome"] | null = null;
  const claim: CheckClaim = {
    id: CHECK_ID,
    settle: async (decision) => {
      if (owner === "gate") published = decision.outcome;
      database.exec("BEGIN IMMEDIATE");
      return owner;
    },
    published: () => published,
  };
  const release = () => {
    database.exec("ROLLBACK");
    database.close();
  };
  return { claim, release };
}

async function check(root: string, now: Date, claim?: CheckClaim) {
  return checkKnowledgeAction({
    workingDirectory: root,
    action: "commit",
    enforcementPoint: "git_hook",
    environment: agentEnvironment(),
    now,
    ...(claim === undefined ? {} : { claim }),
  });
}

describe("a published check whose record the store refused (pli_6de1981d)", () => {
  it("keeps the decision past the hook's deadline, and the next call records it with its outcome", async () => {
    const root = await repository(29);
    await launched();
    await sessionStart(root, "startup");
    const { claim, release } = await claimThatLocksTheStore(root, "gate");
    const started = performance.now();
    let first;
    try {
      first = await check(root, decidedAt, claim);
    } finally {
      release();
    }
    // The hook acted on the published decision while the record was still waiting.
    expect(performance.now() - started).toBeGreaterThan(HOOK_DEADLINE_MS);
    expect(claim.published()).toBe("allowed");
    expect(first).toMatchObject({ outcome: "allowed", recorded: false });
    expect(first.kept).not.toBeNull();
    expect(keptCheckNotice(first.kept!.error)).toContain("knowledge_check_kept");
    expect(await checks(root)).toEqual([]);

    const next = await check(root, nextCallAt);
    expect(next).toMatchObject({ outcome: "allowed", recorded: true, kept: null });
    expect(next.replayFailure).toBeNull();
    const recorded = await checks(root);
    expect(recorded).toHaveLength(2);
    expect(recorded[0]).toMatchObject({
      actor: "agent",
      sessionDigest: sha256(session),
      action: "commit",
      enforcementPoint: "git_hook",
      outcome: "allowed",
      versionVerification: LOCAL_KNOWLEDGE_VERSION_VERIFICATION,
      occurredAt: decidedAt.toISOString(),
    });
    expect(recorded[0]).not.toHaveProperty("failedOpenCause");
    expect(recorded[1]).toMatchObject({ occurredAt: nextCallAt.toISOString() });
    await expect(access(marker(root))).rejects.toThrow();
  }, 30_000);

  it("keeps a late check with who decided it, its check ID, and its late outcome", async () => {
    const root = await repository(29);
    await launched();
    await sessionStart(root, "startup");
    const { claim, release } = await claimThatLocksTheStore(root, "hook");
    let late;
    try {
      late = await check(root, decidedAt, claim);
    } finally {
      release();
    }
    expect(late).toMatchObject({ outcome: "late", recorded: false });
    expect(late.kept).not.toBeNull();

    await check(root, nextCallAt);
    expect((await checks(root))[0]).toMatchObject({
      actor: "agent",
      sessionDigest: sha256(session),
      outcome: "failed_open",
      failedOpenCause: "deadline",
      checkId: CHECK_ID,
      lateOutcome: "allowed",
      occurredAt: decidedAt.toISOString(),
    });
  }, 30_000);

  it("records a kept check once when a replay meets it again", async () => {
    const root = await repository(29);
    await mkdir(resolve(root, ".git/lervo"), { recursive: true });
    // As when the store took the record and then threw, or a replay stopped before the removal.
    await writeFile(marker(root), `${keptLine(root, "held")}\n`);
    await check(root, new Date("2026-12-01T09:05:00.000Z"));
    await writeFile(marker(root), `${keptLine(root, "held")}\n`);
    await check(root, new Date("2026-12-01T09:06:00.000Z"));
    expect(
      (await checks(root)).filter((event) => event.occurredAt === decidedAt.toISOString()),
    ).toHaveLength(1);
  });

  it("sets aside lines it cannot record and records the rest", async () => {
    const root = await repository(29);
    const unreadable = ["{ not json", keptLine(root, "maybe")];
    await mkdir(resolve(root, ".git/lervo"), { recursive: true });
    await writeFile(
      marker(root),
      `${unreadable[0]}\n${keptLine(root, "held")}\n${unreadable[1]}\n`,
    );
    const next = await check(root, nextCallAt);
    expect(gateMarkerReplayNotice(next.replayFailure!.error)).toContain(
      "knowledge_kept_checks_unreadable",
    );
    expect(await checks(root)).toMatchObject([
      { action: "push", outcome: "held", occurredAt: decidedAt.toISOString() },
      { action: "commit", occurredAt: nextCallAt.toISOString() },
    ]);
    expect(await readFile(aside(root), "utf8")).toBe(`${unreadable.join("\n")}\n`);
    await expect(access(marker(root))).rejects.toThrow();
    // What was set aside is not read again, so the next call replays cleanly.
    expect((await check(root, new Date("2026-12-01T09:06:00.000Z"))).replayFailure).toBeNull();
  });
});

/** A marker line keeping an unmanaged push check decided at `decidedAt` with `outcome`. */
function keptLine(root: string, outcome: string): string {
  return JSON.stringify({
    occurredAt: decidedAt.toISOString(),
    check: {
      ...knowledgeGateCheckRecord({
        decision: {
          outcome: "held",
          acknowledgedRuleSetDigest: null,
          currentRuleSetDigest: sha256("rules"),
        },
        actor: "unmanaged",
        providerSessionId: null,
        executionRoot: root,
        action: "push",
        enforcementPoint: "git_hook",
        versionVerification: LOCAL_KNOWLEDGE_VERSION_VERIFICATION,
        late: null,
      }),
      outcome,
    },
  });
}
