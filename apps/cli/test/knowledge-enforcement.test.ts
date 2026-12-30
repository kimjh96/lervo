// The acknowledgement gate and change delivery of ADR-0687 (delivery, "Next tool call after a
// change", "Acknowledgement", and "Enforcement points"), through the provider pre-tool hook, the
// check Lervo's Git hooks and the claim command run, and the failed-open marker.
import { execFileSync } from "node:child_process";
import {
  access,
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { knowledgeStoreDirectoryOf, openKnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import {
  acknowledgeKnowledge,
  changeKnowledgeRule,
  readDeliverableKnowledgeRules,
  writeKnowledge,
} from "@lervo/repository-knowledge-runtime";
import { describe, expect, it, vi } from "vitest";

import { readDocumentFreshnessUncheckedChanges } from "../../../packages/repository-knowledge/src/document-freshness-unchecked-store.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { LOCAL_KNOWLEDGE_VERSION_VERIFICATION } from "../src/knowledge-action-gate.js";
import {
  assertClaimAcknowledged,
  KnowledgeClaimHeldError,
  KnowledgeClaimUncheckedError,
} from "../src/knowledge-claim-gate.js";
import { leaveFailedOpenMarker } from "../src/knowledge-failed-open-marker.js";
import { checkKnowledgeAction, recordFailedOpenCheck } from "../src/knowledge-gate-check.js";
import { gateMarkerReplayNotice } from "../src/knowledge-gate-marker-replay.js";
import { GATE_HELD_EXIT, runKnowledgeGate } from "../src/knowledge-gate-command.js";
import { providerCheckId } from "../src/knowledge-late-check.js";
import { runKnowledgeAck } from "../src/knowledge-store-command.js";
import { readTerminalKnowledgeSession } from "../src/terminal-knowledge-session.js";
import type { ParsedPreToolUseInput } from "../src/terminal-hook-contract.js";
import type { SessionAgentLookup } from "../src/session-agent.js";
import {
  enforceBeforeToolCall,
  recordUncheckedActions,
} from "../src/terminal-knowledge-enforcement.js";
import { TERMINAL_HOOK_LIMITS } from "../src/terminal-hook-limits.js";
import { answerKnowledgeHook } from "../src/terminal-knowledge-hooks.js";
import { runWorkforceCommand } from "../src/workforce-command.js";
import {
  commitRule,
  deliveries,
  io,
  pathRule,
  repository,
  sessionStart,
  storeEvents,
  tool,
} from "./knowledge-delivery-fixture.js";

const agentId = `agt_${"d".repeat(24)}`;
const session = "session-1";
const now = new Date("2026-12-01T09:00:00.000Z");
/**
 * What a command in the agent's session carries: its provider session and where Lervo's records
 * are. The agent comes from the session's launch record, never from `LERVO_AGENT_ID`.
 */
const agentEnvironment = (extra: NodeJS.ProcessEnv = { CLAUDE_CODE_SESSION_ID: session }) => ({
  LERVO_USER_STATE_DIRECTORY: process.env.LERVO_USER_STATE_DIRECTORY!,
  ...extra,
});

const changedPathRule = `---\nlervo:\n  durableInstruction:\n    ruleId: ${pathRule}\n    scope:\n      paths: [apps/**]\n---\n\n# Keep CLI modules small\n\nKeep each CLI module under 300 lines.\n`;

async function changePathRule(root: string): Promise<void> {
  await writeFile(resolve(root, `docs/instructions/generated/${pathRule}.md`), changedPathRule);
}

const checks = (root: string) => storeEvents(root, "knowledge.action.checked");
/** A check the hook stopped waiting for. */
const GAVE_UP = { cause: "deadline" } as const;
/**
 * What a gate or the pre-tool hook says when the Git directory's `lervo` directory is at mode 000:
 * neither marker in it replays, and each failure is told (pli_6972bab6).
 */
const markersUnreadable =
  "Lervo could not replay the checks earlier gates could not finish (knowledge_failed_open_replay_failed, Error:EACCES); their marker stays for a later call. Lervo could not record the checks earlier gates kept (knowledge_kept_checks_replay_failed, Error:EACCES); their marker stays for a later call.";

/** The hosted launch record that names the session's agent, as the ADE writes it. */
async function launched(
  sessionId = session,
  provider: "claude" | "codex" = "claude",
): Promise<void> {
  await recordHostedLaunch(hostedLaunchRecordsPath(), {
    schemaVersion: 1,
    workspaceId: `wsp_${"e".repeat(24)}`,
    sessionId,
    provider,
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

/** Launch records that do not read: a file that is not JSON. */
async function corruptLaunchRecords(): Promise<void> {
  const path = hostedLaunchRecordsPath();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "{ not json", { mode: 0o600 });
}

/** A session that read a path rule, then wrote under it, before the rule changed. */
async function sessionBeforeChange(root: string): Promise<void> {
  await sessionStart(root, "startup");
  await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
  await tool(root, "Write", { file_path: resolve(root, "apps/b.ts"), content: "export {};\n" });
}

describe("change delivery at the next tool call (delivery, Next tool call after a change)", () => {
  it("tells the change once with its earlier text, the touched paths, and that the call already ran", async () => {
    const root = await repository();
    await launched();
    await sessionBeforeChange(root);
    await changePathRule(root);

    const told = (await tool(root, "Grep", { path: resolve(root, "docs") })).hookSpecificOutput!;
    expect(told.permissionDecision).toBeUndefined();
    const context = told.additionalContext!;
    expect(context).toMatch(/^Lervo knowledge v0 \(sha256:[a-f0-9]{64}\)/u);
    expect(context).toContain("already ran on the earlier rules");
    expect(context).toContain(`Owner rule ${pathRule} changed. Before:`);
    expect(context).toContain("Split CLI modules by responsibility.");
    expect(context).toContain("Keep each CLI module under 300 lines.");
    expect(context).toContain("candidates to check, not findings: apps/b.ts.");
    expect(context).toContain("lervo knowledge ack --version 0");
    // Told once: the next call says nothing about it.
    expect(await tool(root, "Grep", { path: resolve(root, "docs") })).toEqual({});
    const recorded = await deliveries(root);
    expect(recorded.at(-1)).toMatchObject({
      trigger: "tool_call",
      decision: "context",
      loadedRuleIds: [pathRule],
      agentId,
    });
    expect(JSON.stringify(recorded)).not.toContain("300 lines");
  });

  it("asks no acknowledgement of a session the gate never holds", async () => {
    const root = await repository();
    await sessionBeforeChange(root);
    await changePathRule(root);
    const context = (await tool(root, "Grep", { path: resolve(root, "docs") })).hookSpecificOutput!
      .additionalContext!;
    expect(context).toContain(`Owner rule ${pathRule} changed.`);
    expect(context).not.toContain("lervo knowledge ack");
  });
});

/** What the pre-tool hook adds to a commit it lets run in a repository with no relation web. */
const uncheckedCommit = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    additionalContext:
      "Lervo could not check documents for this commit (relation_web_missing); the turn end, else the resident, checks it.",
  },
};

describe("the acknowledgement gate at the provider hook (delivery, Enforcement points)", () => {
  it("holds an agent's commit until it acknowledges, as a deny, and records each check", async () => {
    const root = await repository();
    await launched();
    await sessionBeforeChange(root);
    await changePathRule(root);

    const held = (await tool(root, "Bash", { command: "git commit -m 'feat: x'" }))
      .hookSpecificOutput!;
    expect(held.permissionDecision).toBe("deny");
    expect(held.additionalContext).toBeUndefined();
    expect(held.permissionDecisionReason).toContain("Held: this session has not acknowledged");
    expect(held.permissionDecisionReason).toContain("The commit did not run.");
    expect(held.permissionDecisionReason).toContain("Keep each CLI module under 300 lines.");
    // Held until acknowledged, however often it is asked.
    expect(
      (await tool(root, "Bash", { command: "git commit -m 'feat: x'" })).hookSpecificOutput!
        .permissionDecision,
    ).toBe("deny");
    const [first] = await checks(root);
    expect(first).toMatchObject({
      actor: "agent",
      sessionDigest: sha256(session),
      action: "commit",
      enforcementPoint: "provider_hook",
      // Compared from the baseline, which is not an acknowledgement.
      acknowledgedRuleSetDigest: null,
      outcome: "held",
      versionVerification: "verified",
    });
    // Below schema 29 the store takes no check ID, so a reader counts the check as its own.
    expect(first).not.toHaveProperty("checkId");
    expect((await deliveries(root)).at(-1)).toMatchObject({ trigger: "gate", decision: "deny" });

    const acknowledged = io(root);
    expect(
      await runKnowledgeAck(
        ["--version", "0", "--applied", pathRule, "--session", session, "--agent", agentId],
        acknowledged.value,
        {},
      ),
      acknowledged.stderr.join(""),
    ).toBe(0);
    // The commit's own rule is denied once, then the commit runs.
    const scoped = (await tool(root, "Bash", { command: "git commit -m 'feat: x'" }))
      .hookSpecificOutput!;
    expect(scoped.permissionDecisionReason).toContain(`Owner rule ${commitRule}`);
    // Let run: the only context is ADR-0716's line that this repository has no relation web.
    expect(await tool(root, "Bash", { command: "git commit -m 'feat: x'" })).toEqual(
      uncheckedCommit,
    );
    const last = (await checks(root)).at(-1)!;
    expect(last).toMatchObject({ actor: "agent", outcome: "allowed" });
    expect(last.acknowledgedRuleSetDigest).toBe(last.currentRuleSetDigest);
  });

  it("names a received rule that became unreadable in the reason, with the text it received", async () => {
    // While the repository holds its rules, an unreadable file leaves the rule-set digest, so the
    // digest changes and the next commit is held; the reason must say why.
    const root = await repository();
    await launched();
    await sessionBeforeChange(root);
    await writeFile(
      resolve(root, `docs/instructions/generated/${pathRule}.md`),
      "no title, so delivery cannot name this rule\n",
    );
    const held = (await tool(root, "Bash", { command: "git commit -m 'feat: x'" }))
      .hookSpecificOutput!;
    expect(held.permissionDecision).toBe("deny");
    expect(held.permissionDecisionReason).toContain(
      `Owner rule ${pathRule} could not be read; its last received text still applies:`,
    );
    expect(held.permissionDecisionReason).toContain("Split CLI modules by responsibility.");
    expect(held.permissionDecisionReason).not.toContain("no longer applies");
  });

  it("never holds a person's commit, and records it as unmanaged", async () => {
    // A hook the resident context server answers runs with the server's environment, which may
    // name whichever agent started it; only the session's launch record names its agent.
    process.env.LERVO_AGENT_ID = agentId;
    const root = await repository();
    await sessionBeforeChange(root);
    await changePathRule(root);
    await tool(root, "Bash", { command: "git commit -m 'feat: x'" });
    // Let run: the only context is ADR-0716's line that this repository has no relation web.
    expect(await tool(root, "Bash", { command: "git commit -m 'feat: x'" })).toEqual(
      uncheckedCommit,
    );
    for (const check of await checks(root)) {
      expect(check).toMatchObject({ actor: "unmanaged", outcome: "allowed" });
      expect(check.sessionDigest).toBeUndefined();
      expect(check.acknowledgedRuleSetDigest).toBeNull();
    }
  });
});

describe("the check Lervo's Git hooks and the claim command run", () => {
  it("allows and records a person's commit, and holds an agent session that never received rules", async () => {
    const root = await repository();
    await launched();
    expect(
      await checkKnowledgeAction({
        workingDirectory: root,
        action: "commit",
        enforcementPoint: "git_hook",
        environment: {},
        now,
      }),
    ).toEqual({
      outcome: "allowed",
      reason: null,
      recorded: true,
      kept: null,
      replayFailure: null,
    });
    const held = await checkKnowledgeAction({
      workingDirectory: root,
      action: "push",
      enforcementPoint: "git_hook",
      environment: agentEnvironment(),
      now,
    });
    expect(held.outcome).toBe("held");
    expect(held.reason).toContain("The push did not run.");
    expect(await checks(root)).toMatchObject([
      { actor: "unmanaged", action: "commit", enforcementPoint: "git_hook", outcome: "allowed" },
      { actor: "agent", action: "push", enforcementPoint: "git_hook", outcome: "held" },
    ]);
  });

  it("finds the agent from the session's launch record when the command names only its session", async () => {
    const root = await repository();
    await launched();
    expect(
      (
        await checkKnowledgeAction({
          workingDirectory: root,
          action: "commit",
          enforcementPoint: "git_hook",
          // A Git hook inherits the session's environment, which names where its records are.
          environment: {
            CLAUDE_CODE_SESSION_ID: session,
            LERVO_USER_STATE_DIRECTORY: process.env.LERVO_USER_STATE_DIRECTORY!,
          },
          now,
        })
      ).outcome,
    ).toBe("held");
    expect((await checks(root))[0]).toMatchObject({
      actor: "agent",
      sessionDigest: sha256(session),
    });
  });

  it("finds the agent session a Codex command names, and holds it at the Git hook", async () => {
    // Orin's condition 2: a Codex session whose pre-tool hook never ran is held where Lervo's Git
    // hook runs, and nothing asks the owner to trust the worktree's hooks.
    const root = await repository();
    await launched("thread-1", "codex");
    const held = await checkKnowledgeAction({
      workingDirectory: root,
      action: "commit",
      enforcementPoint: "git_hook",
      environment: agentEnvironment({ CODEX_THREAD_ID: "thread-1" }),
      now,
    });
    expect(held.outcome).toBe("held");
    expect(held.reason).not.toMatch(/trust/iu);
    expect((await checks(root))[0]).toMatchObject({ sessionDigest: sha256("thread-1") });
  });

  it("holds against this host's store while the Hub is unreachable, recorded as unverified", async () => {
    // Orin's condition 1: only whether the Hub has something newer is unknown.
    const root = await repository();
    await launched();
    await sessionBeforeChange(root);
    await changePathRule(root);
    const held = await checkKnowledgeAction({
      workingDirectory: root,
      action: "commit",
      enforcementPoint: "git_hook",
      environment: agentEnvironment(),
      now,
      versionVerification: "unverified",
    });
    expect(held.outcome).toBe("held");
    expect((await checks(root)).at(-1)).toMatchObject({
      outcome: "held",
      versionVerification: "unverified",
    });
  });

  it("holds an unacknowledged claim before it is written", async () => {
    const root = await repository();
    await launched();
    Object.assign(process.env, agentEnvironment());
    const workforce = io(root);
    expect(
      await runWorkforceCommand(
        "assignment",
        [
          "claim",
          "--root",
          root,
          "--assignment",
          `asg_${"1".repeat(24)}`,
          "--agent",
          agentId,
          "--session",
          "ses_claimant",
          "--write",
        ],
        workforce.value,
      ),
    ).toBe(1);
    expect(workforce.stderr.join("")).toContain(
      "knowledge_acknowledgement_required: Lervo knowledge v0",
    );
    await expect(
      assertClaimAcknowledged(root, { stderr: () => {} }, agentEnvironment()),
    ).rejects.toBeInstanceOf(KnowledgeClaimHeldError);
    await expect(assertClaimAcknowledged(root, { stderr: () => {} }, {})).resolves.toBeUndefined();
    expect((await checks(root)).map((check) => [check.enforcementPoint, check.outcome])).toEqual([
      ["lervo_cli", "held"],
      ["lervo_cli", "held"],
      ["lervo_cli", "allowed"],
    ]);
  });
});

/** The refusal of a claim whose check could not finish; a claim that is let through fails here. */
async function refusedClaim(
  ...claim: Parameters<typeof assertClaimAcknowledged>
): Promise<KnowledgeClaimUncheckedError> {
  const refused = await assertClaimAcknowledged(...claim).then(
    () => null,
    (error: unknown) => error,
  );
  if (!(refused instanceof KnowledgeClaimUncheckedError))
    throw new Error(`The claim was not refused as unchecked: ${String(refused)}`);
  return refused;
}

describe("who acts, as only the launch records say (ADR-0696 part 1)", () => {
  const actions = [
    ["commit", "git commit -m 'feat: x'"],
    ["push", "git push origin HEAD"],
    ["merge", "gh pr merge 878 --merge"],
    ["claim", `lervo assignment claim --assignment asg_${"1".repeat(24)} --write`],
  ] as const;

  it("refuses each action of a session whose launch records do not read, and never records it as a person's", async () => {
    const root = await repository();
    await sessionBeforeChange(root);
    await changePathRule(root);
    await corruptLaunchRecords();
    for (const [action, command] of actions) {
      const answer = (await tool(root, "Bash", { command })).hookSpecificOutput!;
      expect(answer.permissionDecision).toBe("deny");
      expect(answer.permissionDecisionReason).toMatch(
        /^knowledge_gate_session_unreadable: Lervo could not read the launch records/u,
      );
      expect(answer.permissionDecisionReason).toContain(`The ${action} did not run. Run it again;`);
    }
    // A call that takes no such action runs.
    const status = await tool(root, "Bash", { command: "git status" });
    expect(status.hookSpecificOutput?.permissionDecision).not.toBe("deny");
    const providerChecks = (await checks(root)).filter(
      (check) => check.enforcementPoint === "provider_hook",
    );
    expect(providerChecks.map((check) => check.action)).toEqual([
      "commit",
      "push",
      "merge",
      "claim",
    ]);
    for (const check of providerChecks) {
      expect(check).toMatchObject({
        actor: "unmanaged",
        outcome: "failed_open",
        versionVerification: "unverified",
        acknowledgedRuleSetDigest: null,
        currentRuleSetDigest: null,
      });
      expect(check.sessionDigest).toBeUndefined();
    }
    expect((await checks(root)).some((check) => check.outcome === "allowed")).toBe(false);
  });

  it("refuses at the Git hook and at the claim, and records both misses", async () => {
    const root = await repository();
    await corruptLaunchRecords();
    for (const [action, enforcementPoint] of [
      ["commit", "git_hook"],
      ["push", "git_hook"],
      ["claim", "lervo_cli"],
    ] as const)
      expect(
        await checkKnowledgeAction({
          workingDirectory: root,
          action,
          enforcementPoint,
          environment: agentEnvironment(),
          now,
        }),
      ).toEqual({
        outcome: "refused",
        reason: expect.stringMatching(
          new RegExp(`^knowledge_gate_session_unreadable: .*The ${action} did not run\\.`, "u"),
        ),
        recorded: true,
        kept: null,
        replayFailure: null,
      });
    const refused = await refusedClaim(root, { stderr: () => {} }, agentEnvironment());
    expect(refused.code).toBe("knowledge_claim_session_unreadable");
    expect(refused.message).toContain("could not read the launch records");
    expect(refused.message).toContain("Nothing was claimed. Run the claim again");
    expect(
      (await checks(root)).map((check) => [check.action, check.enforcementPoint, check.outcome]),
    ).toEqual([
      ["commit", "git_hook", "failed_open"],
      ["push", "git_hook", "failed_open"],
      ["claim", "lervo_cli", "failed_open"],
      ["claim", "lervo_cli", "failed_open"],
    ]);
    // Nothing the unknown session did passed as a person's allowed action.
    expect((await checks(root)).some((check) => check.outcome === "allowed")).toBe(false);
  });

  it("claims nothing when the command's check cannot finish, and says the code first", async () => {
    const root = await repository();
    await corruptLaunchRecords();
    Object.assign(process.env, agentEnvironment());
    const command = io(root);
    expect(
      await runWorkforceCommand(
        "assignment",
        [
          "claim",
          "--assignment",
          `asg_${"1".repeat(24)}`,
          "--agent",
          agentId,
          "--session",
          "ses_claimant",
          "--write",
        ],
        command.value,
      ),
    ).toBe(1);
    expect(command.stderr.join("")).toMatch(
      /^knowledge_claim_session_unreadable: Lervo could not/u,
    );
    expect((await checks(root)).map((check) => [check.action, check.outcome])).toEqual([
      ["claim", "failed_open"],
    ]);
  });

  it("says a notice about the records before the refusal, each on a line of its own", async () => {
    const root = await repository();
    await corruptLaunchRecords();
    Object.assign(process.env, agentEnvironment());
    await leaveFailedOpenMarker(root, "commit", "git_hook", now, GAVE_UP);
    const directory = resolve(root, ".git/lervo");
    const command = io(root);
    const claim = ["claim", "--assignment", `asg_${"1".repeat(24)}`, "--agent", agentId];
    await chmod(directory, 0o000);
    let status;
    try {
      status = await runWorkforceCommand(
        "assignment",
        [...claim, "--session", "ses_claimant", "--write"],
        command.value,
      );
    } finally {
      await chmod(directory, 0o700);
    }
    expect(status).toBe(1);
    const [notice, refusal] = command.stderr.join("").split("\n");
    expect(notice).toBe(markersUnreadable);
    expect(refusal).toMatch(/^knowledge_claim_session_unreadable: Lervo could not/u);
  });

  it("refuses a claim whose check failed, and says when nothing could record the miss", async () => {
    const outside = await mkdtemp(resolve(tmpdir(), "lervo-claim-outside-"));
    const stderr: string[] = [];
    let refused;
    try {
      refused = await refusedClaim(outside, { stderr: (line) => stderr.push(line) }, {});
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
    expect(refused.code).toBe("knowledge_claim_check_failed");
    // Only the failure's name and code, never its message, which can name a path.
    expect(refused.message).toMatch(
      /owner rules \([\w:]+\)\. Nothing was claimed\. Run the claim again/u,
    );
    expect(`${refused.message}${stderr.join("")}`).not.toContain(outside);
    expect(stderr.join("")).toContain("(knowledge_gate_unrecorded, no_git_directory)");
  });

  it("says the refusal first and then that the replay failed (pli_05498a90)", async () => {
    const root = await repository();
    await corruptLaunchRecords();
    await leaveFailedOpenMarker(
      root,
      "commit",
      "git_hook",
      new Date("2026-12-01T08:00:00.000Z"),
      GAVE_UP,
    );
    const directory = resolve(root, ".git/lervo");
    const replayFailed = markersUnreadable;
    const gate = io(root);
    const claim: string[] = [];
    await chmod(directory, 0o000);
    let status;
    let refused;
    try {
      status = await runKnowledgeGate(
        ["--action", "push", "--root", root],
        gate.value,
        agentEnvironment(),
        now,
      );
      refused = await refusedClaim(
        root,
        { stderr: (line) => claim.push(line) },
        agentEnvironment(),
      );
    } finally {
      await chmod(directory, 0o700);
    }
    // The notice about earlier records claims nothing about this push.
    expect(status).toBe(GATE_HELD_EXIT);
    expect(gate.stderr).toHaveLength(2);
    expect(gate.stderr[0]).toMatch(/^knowledge_gate_session_unreadable: .*The push did not run\./u);
    expect(gate.stderr[1]).toBe(`${replayFailed}\n`);
    expect(replayFailed).not.toMatch(/\b(checked|allowed|held)\b/u);
    expect(claim).toEqual([`${replayFailed}\n`]);
    expect(refused.code).toBe("knowledge_claim_session_unreadable");
    expect(
      (await checks(root)).map((check) => [check.action, check.enforcementPoint, check.outcome]),
    ).toEqual([
      ["push", "git_hook", "failed_open"],
      ["claim", "lervo_cli", "failed_open"],
    ]);
  });

  it("refuses an acknowledgement whose session's launch records do not read", async () => {
    // `ack` would otherwise record an acknowledgement for an agent no record names.
    const root = await repository();
    await corruptLaunchRecords();
    const refused = io(root);
    expect(await runKnowledgeAck(["--version", "0"], refused.value, agentEnvironment())).toBe(1);
    expect(refused.stderr.join("")).toContain(
      "could not read the launch records that name this session's agent",
    );
    expect(await storeEvents(root, "knowledge.delivery.acknowledged")).toEqual([]);
    // With `LERVO_AGENT_ID` set as well, it still names no one.
    const withVariable = io(root);
    expect(
      await runKnowledgeAck(
        ["--version", "0"],
        withVariable.value,
        agentEnvironment({ CLAUDE_CODE_SESSION_ID: session, LERVO_AGENT_ID: agentId }),
      ),
    ).toBe(1);
    expect(await storeEvents(root, "knowledge.delivery.acknowledged")).toEqual([]);
  });

  it("finds the agent of a session nested in another, which names both provider variables", async () => {
    const root = await repository();
    await launched("thread-1", "codex");
    const held = await checkKnowledgeAction({
      workingDirectory: root,
      action: "commit",
      enforcementPoint: "git_hook",
      environment: agentEnvironment({
        CLAUDE_CODE_SESSION_ID: "outer-session",
        CODEX_THREAD_ID: "thread-1",
      }),
      now,
    });
    expect(held.outcome).toBe("held");
    expect((await checks(root))[0]).toMatchObject({
      actor: "agent",
      sessionDigest: sha256("thread-1"),
      outcome: "held",
    });
  });

  it("never takes LERVO_AGENT_ID alone for the agent", async () => {
    const root = await repository();
    const environment = agentEnvironment({
      LERVO_AGENT_ID: agentId,
      CLAUDE_CODE_SESSION_ID: session,
    });
    expect(
      await checkKnowledgeAction({
        workingDirectory: root,
        action: "commit",
        enforcementPoint: "git_hook",
        environment,
        now,
      }),
    ).toEqual({
      outcome: "allowed",
      reason: null,
      recorded: true,
      kept: null,
      replayFailure: null,
    });
    expect((await checks(root))[0]).toMatchObject({ actor: "unmanaged", outcome: "allowed" });
    const acknowledged = io(root);
    expect(await runKnowledgeAck(["--version", "0"], acknowledged.value, environment)).toBe(1);
    expect(acknowledged.stderr.join("")).toContain("Only an agent session acknowledges");
  });
});

describe("the failed-open marker (Orin's condition 4)", () => {
  const replay = (root: string) =>
    checkKnowledgeAction({
      workingDirectory: root,
      action: "commit",
      enforcementPoint: "git_hook",
      environment: {},
      now,
    });

  it("records each action at the point that let it run, then removes the marker", async () => {
    const root = await repository();
    await leaveFailedOpenMarker(
      root,
      "commit",
      "git_hook",
      new Date("2026-12-01T08:00:00.000Z"),
      GAVE_UP,
    );
    await leaveFailedOpenMarker(
      root,
      "claim",
      "lervo_cli",
      new Date("2026-12-01T08:00:01.000Z"),
      GAVE_UP,
    );
    const marker = resolve(root, ".git/lervo/failed-open");
    expect(await readFile(marker, "utf8")).toBe(
      "commit git_hook 2026-12-01T08:00:00Z deadline\nclaim lervo_cli 2026-12-01T08:00:01Z deadline\n",
    );
    // A line an older Git hook wrote names no point: it was the Git hook's.
    await appendFile(marker, "push 2026-12-01T08:00:02Z\n");
    await replay(root);
    await expect(access(marker)).rejects.toThrow();
    expect(await readdir(resolve(root, ".git/lervo"))).toEqual([]);
    expect(await checks(root)).toMatchObject([
      {
        actor: "unmanaged",
        action: "commit",
        enforcementPoint: "git_hook",
        outcome: "failed_open",
        versionVerification: "unverified",
        acknowledgedRuleSetDigest: null,
        currentRuleSetDigest: null,
        occurredAt: "2026-12-01T08:00:00.000Z",
      },
      { action: "claim", enforcementPoint: "lervo_cli", outcome: "failed_open" },
      { action: "push", enforcementPoint: "git_hook", outcome: "failed_open" },
      { action: "commit", enforcementPoint: "git_hook", outcome: "allowed" },
    ]);
  });

  it("keeps a line a gate appends while a replay runs, and records a stopped replay once", async () => {
    const root = await repository();
    const directory = resolve(root, ".git/lervo");
    // A replay claimed the marker by renaming it and stopped after recording its line.
    await leaveFailedOpenMarker(
      root,
      "push",
      "git_hook",
      new Date("2026-12-01T08:00:00.000Z"),
      GAVE_UP,
    );
    const claimed = resolve(directory, `failed-open.4242.${"a".repeat(16)}`);
    await rename(resolve(directory, "failed-open"), claimed);
    await replay(root);
    await writeFile(claimed, "push git_hook 2026-12-01T08:00:00Z\n");
    // Meanwhile a gate appended to a new marker, which the claimed file never held.
    await leaveFailedOpenMarker(
      root,
      "commit",
      "git_hook",
      new Date("2026-12-01T08:00:05.000Z"),
      GAVE_UP,
    );
    await replay(root);
    expect(await readdir(directory)).toEqual([]);
    expect(
      (await checks(root))
        .filter((check) => check.outcome === "failed_open")
        .map((check) => [check.action, check.occurredAt]),
    ).toEqual([
      ["push", "2026-12-01T08:00:00.000Z"],
      ["commit", "2026-12-01T08:00:05.000Z"],
    ]);
  });

  // At 500 the directory lists and its files stat, so only the claim's rename fails; at 000 and 600
  // nothing in it stats, so the kept checks' marker cannot be replayed either.
  const failedOpenUnreadable =
    "Lervo could not replay the checks earlier gates could not finish (knowledge_failed_open_replay_failed, Error:EACCES); their marker stays for a later call.";
  it.each([
    ["000", 0o000, ["failed_open", "kept_checks"], markersUnreadable],
    ["500", 0o500, ["failed_open"], failedOpenUnreadable],
    ["600", 0o600, ["failed_open", "kept_checks"], markersUnreadable],
  ] as const)(
    "still holds a held commit when its marker directory is at mode %s, says so, and replays the marker once it reads (pli_9d2785db)",
    async (_named, mode, unreplayed, notice) => {
      const root = await repository();
      await launched();
      await sessionBeforeChange(root);
      await changePathRule(root);
      await leaveFailedOpenMarker(
        root,
        "push",
        "git_hook",
        new Date("2026-12-01T08:00:00.000Z"),
        GAVE_UP,
      );
      const directory = resolve(root, ".git/lervo");
      await chmod(directory, mode);
      let held;
      try {
        held = await checkKnowledgeAction({
          workingDirectory: root,
          action: "commit",
          enforcementPoint: "git_hook",
          environment: agentEnvironment(),
          now,
        });
      } finally {
        await chmod(directory, 0o700);
      }
      expect(held.outcome).toBe("held");
      expect(held.replayFailure).toEqual({
        failures: unreplayed.map((marker) => ({
          marker,
          error: expect.objectContaining({ code: "EACCES" }),
        })),
      });
      expect((await checks(root)).map((check) => check.outcome)).toEqual(["held"]);
      expect(await readdir(directory)).toEqual(["failed-open"]);
      // The notice names the failure's kind, never its message, which holds the checkout's path.
      expect(gateMarkerReplayNotice(held.replayFailure!)).toBe(notice);

      expect((await replay(root)).replayFailure).toBeNull();
      expect(await readdir(directory)).toEqual([]);
      expect(
        (await checks(root)).map((check) => [check.action, check.outcome]).slice(0, 2),
      ).toEqual([
        ["commit", "held"],
        ["push", "failed_open"],
      ]);
    },
  );

  it("holds a held push at the Git hook and says the replay failed (pli_9d2785db)", async () => {
    const root = await repository();
    await launched();
    await sessionBeforeChange(root);
    await changePathRule(root);
    await leaveFailedOpenMarker(
      root,
      "push",
      "git_hook",
      new Date("2026-12-01T08:00:00.000Z"),
      GAVE_UP,
    );
    const directory = resolve(root, ".git/lervo");
    const gate = io(root);
    await chmod(directory, 0o000);
    let status;
    try {
      status = await runKnowledgeGate(
        ["--action", "push", "--root", root],
        gate.value,
        agentEnvironment(),
        now,
      );
    } finally {
      await chmod(directory, 0o700);
    }
    expect(status).toBe(GATE_HELD_EXIT);
    expect(gate.stderr).toHaveLength(2);
    expect(gate.stderr[0]).toContain("The push did not run.");
    expect(gate.stderr[1]).toBe(`${markersUnreadable}\n`);
  });

  it("tells the claimant when the claim gate could not replay the marker (pli_9d2785db)", async () => {
    const root = await repository();
    await leaveFailedOpenMarker(
      root,
      "push",
      "git_hook",
      new Date("2026-12-01T08:00:00.000Z"),
      GAVE_UP,
    );
    const directory = resolve(root, ".git/lervo");
    const stderr: string[] = [];
    await chmod(directory, 0o000);
    try {
      await assertClaimAcknowledged(root, { stderr: (line) => stderr.push(line) }, {});
    } finally {
      await chmod(directory, 0o700);
    }
    expect(stderr).toEqual([`${markersUnreadable}\n`]);
    expect((await checks(root)).map((check) => check.outcome)).toEqual(["allowed"]);
  });

  it("is also replayed by the next provider pre-tool hook in that checkout", async () => {
    const root = await repository();
    await leaveFailedOpenMarker(
      root,
      "push",
      "git_hook",
      new Date("2026-12-01T08:00:00.000Z"),
      GAVE_UP,
    );
    await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    expect(await checks(root)).toMatchObject([{ action: "push", outcome: "failed_open" }]);
  });

  /** A pre-tool hook call made while the marker directory is at mode 000. */
  const unreadable = async <T>(root: string, call: () => Promise<T>): Promise<T> => {
    const directory = resolve(root, ".git/lervo");
    await chmod(directory, 0o000);
    try {
      return await call();
    } finally {
      await chmod(directory, 0o700);
    }
  };
  const replayFailed = markersUnreadable;

  it("tells a pre-tool hook's session once that the replay failed, and again after one runs (pli_376ccf8b)", async () => {
    const root = await repository();
    await leaveFailedOpenMarker(
      root,
      "push",
      "git_hook",
      new Date("2026-12-01T08:00:00.000Z"),
      GAVE_UP,
    );
    const read = () => tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    // Told after the call's rules, so their version line still leads the answer.
    const first = (await unreadable(root, read)).hookSpecificOutput!.additionalContext!;
    expect(first).toMatch(/^Lervo knowledge v0 \(sha256:[a-f0-9]{64}\)/u);
    expect(first.endsWith(`\n\n${replayFailed}`)).toBe(true);
    // The same failure again says nothing; the marker stays for a later call.
    expect(await unreadable(root, read)).toEqual({});
    expect(await checks(root)).toEqual([]);
    // A replay that runs records the marker's action and forgets the failure it told.
    expect(await read()).toEqual({});
    expect(await checks(root)).toMatchObject([{ action: "push", outcome: "failed_open" }]);
    await leaveFailedOpenMarker(
      root,
      "push",
      "git_hook",
      new Date("2026-12-01T08:00:10.000Z"),
      GAVE_UP,
    );
    expect((await unreadable(root, read)).hookSpecificOutput!.additionalContext).toBe(replayFailed);
  });

  it("still holds a held commit when the pre-tool hook cannot replay, and tells the failure at the next answer (pli_376ccf8b)", async () => {
    const root = await repository();
    await launched();
    await sessionBeforeChange(root);
    await changePathRule(root);
    await leaveFailedOpenMarker(
      root,
      "push",
      "git_hook",
      new Date("2026-12-01T08:00:00.000Z"),
      GAVE_UP,
    );
    const commit = () => tool(root, "Bash", { command: "git commit -m 'feat: x'" });
    const held = (await unreadable(root, commit)).hookSpecificOutput!;
    expect(held.permissionDecision).toBe("deny");
    // The reason is the whole answer, so the failure waits for an answer that is not held.
    expect(held.permissionDecisionReason).toContain("The commit did not run.");
    expect(held.permissionDecisionReason).not.toContain("knowledge_failed_open_replay_failed");
    expect((await checks(root)).map((check) => check.outcome)).toEqual(["held"]);
    const grep = () => tool(root, "Grep", { path: resolve(root, "docs") });
    expect((await unreadable(root, grep)).hookSpecificOutput!.additionalContext).toBe(replayFailed);
    expect(await unreadable(root, grep)).toEqual({});
  });

  it("tells kept checks a held commit's replay set aside at the next answer, once a session (pli_6972bab6)", async () => {
    const root = await repository();
    await launched();
    await sessionBeforeChange(root);
    await changePathRule(root);
    await mkdir(resolve(root, ".git/lervo"), { recursive: true });
    await writeFile(resolve(root, ".git/lervo/unrecorded-checks"), "{ not json\n");
    const held = (await tool(root, "Bash", { command: "git commit -m 'feat: x'" }))
      .hookSpecificOutput!;
    expect(held.permissionDecision).toBe("deny");
    // The held reason is the whole answer, so the replay that set the line aside could not tell it.
    expect(held.permissionDecisionReason).not.toContain("knowledge_kept_checks_unreadable");
    expect(await readFile(resolve(root, ".git/lervo/unrecorded-checks-unreadable"), "utf8")).toBe(
      "{ not json\n",
    );
    const grep = () => tool(root, "Grep", { path: resolve(root, "docs") });
    expect((await grep()).hookSpecificOutput!.additionalContext).toContain(
      "(knowledge_kept_checks_unreadable)",
    );
    expect(await grep()).toEqual({});
  });

  it("tells a kept checks failure after a told failed-open one with the same kind of error (pli_3c7623a7)", async () => {
    const root = await repository();
    const directory = resolve(root, ".git/lervo");
    /** Sets every marker file, under whatever name a claim gave it, to the mode. */
    const markerFiles = async (mode: number) => {
      for (const name of await readdir(directory)) await chmod(resolve(directory, name), mode);
    };
    const read = () => tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    await leaveFailedOpenMarker(
      root,
      "push",
      "git_hook",
      new Date("2026-12-01T08:00:00.000Z"),
      GAVE_UP,
    );
    await markerFiles(0o000);
    let first;
    try {
      first = (await read()).hookSpecificOutput!.additionalContext!;
    } finally {
      await markerFiles(0o600);
    }
    expect(first.endsWith(`\n\n${failedOpenUnreadable}`)).toBe(true);
    await writeFile(resolve(directory, "unrecorded-checks"), "{ not json\n");
    await chmod(resolve(directory, "unrecorded-checks"), 0o000);
    let second;
    try {
      second = await read();
    } finally {
      await markerFiles(0o600);
    }
    // Only the kept checks failed now, with the error the told failed-open failure had.
    expect(await checks(root)).toMatchObject([{ action: "push", outcome: "failed_open" }]);
    expect(second.hookSpecificOutput!.additionalContext).toBe(
      "Lervo could not record the checks earlier gates kept (knowledge_kept_checks_replay_failed, Error:EACCES); their marker stays for a later call.",
    );
  });
});

describe("a provider hook that cannot finish its check (owner rule rule_71ba2fb3)", () => {
  const mergeCheck = providerCheckId(session, "toolu_merge", "merge");
  const merge = (root: string): ParsedPreToolUseInput => ({
    event: "PreToolUse",
    providerSessionId: session,
    toolName: "Bash",
    toolInput: { command: "gh pr merge 878 --merge" },
    toolUseId: "toolu_merge",
    workingDirectory: root,
  });
  const answer = async (root: string, input: ParsedPreToolUseInput) => {
    const output: string[] = [];
    // A budget already spent: the deadline passes before the check starts.
    await answerKnowledgeHook(
      input,
      "claude",
      { cwd: root, stdout: (line) => output.push(line) },
      now,
      process.env,
      { ...TERMINAL_HOOK_LIMITS, knowledge: 0 },
    );
    return output.join("");
  };
  /** All such an answer holds: neither the checkout's commits nor the agent's work were looked at. */
  const onlyUnlooked =
    /"additionalContext":"hook_delivery_unfinished \(written_send_back: deadline\): [^\\"]*\\nhook_delivery_unfinished \(work_change: deadline\): [^\\"]*"/u;

  it("lets a merge whose deadline passed run, and records it as failed open", async () => {
    const root = await repository();
    await launched();
    expect(await answer(root, merge(root))).toMatch(onlyUnlooked);
    expect(await checks(root)).toMatchObject([
      {
        actor: "unmanaged",
        action: "merge",
        enforcementPoint: "provider_hook",
        outcome: "failed_open",
        versionVerification: "unverified",
        acknowledgedRuleSetDigest: null,
        currentRuleSetDigest: null,
      },
    ]);
    // A call that runs no consequential action leaves nothing to record.
    await answer(root, { ...merge(root), toolName: "Read", toolInput: { file_path: "apps/a.ts" } });
    expect(await checks(root)).toHaveLength(1);
  });

  it("records why and the check's ID where the store writes schema 29 (ADR-0855)", async () => {
    const root = await repository(29);
    await launched();
    await answer(root, merge(root));
    expect(await checks(root)).toMatchObject([
      {
        action: "merge",
        enforcementPoint: "provider_hook",
        outcome: "failed_open",
        failedOpenCause: "deadline",
        checkId: mergeCheck,
      },
    ]);
  });

  /** Runs the pre-tool check of a commit, after the hook stopped waiting unless `answering`. */
  async function lateCommitCheck(
    root: string,
    agent: SessionAgentLookup,
    answering = false,
  ): ReturnType<typeof enforceBeforeToolCall> {
    const storage = await openKnowledgeStoreStorage(root);
    try {
      return await enforceBeforeToolCall({
        storage,
        rules: await readDeliverableKnowledgeRules(storage, root, sha256(session)),
        session: await readTerminalKnowledgeSession(root, "claude", session),
        triggers: [{ kind: "action", action: "commit" }],
        agent,
        providerSessionId: session,
        executionRoot: root,
        characterLimit: 9000,
        versionVerification: LOCAL_KNOWLEDGE_VERSION_VERIFICATION,
        answering: () => answering,
        checkId: (action) => providerCheckId(session, "toolu_late", action),
        now,
      });
    } finally {
      await storage.close();
    }
  }
  const lateCheck = providerCheckId(session, "toolu_late", "commit");

  it("records what a check finished past the hook's wait decided, under the call's check ID", async () => {
    const root = await repository(29);
    await launched();
    await sessionBeforeChange(root);
    await changePathRule(root);
    await lateCommitCheck(root, { status: "agent", agent: { agentId, conversationId: null } });
    expect(await checks(root)).toMatchObject([
      {
        actor: "agent",
        action: "commit",
        enforcementPoint: "provider_hook",
        outcome: "failed_open",
        failedOpenCause: "deadline",
        lateOutcome: "held",
        checkId: lateCheck,
      },
    ]);
  });

  it("records a check decided in time under the call's check ID (ADR-0855)", async () => {
    const root = await repository(29);
    await launched();
    await sessionBeforeChange(root);
    await changePathRule(root);
    await lateCommitCheck(
      root,
      { status: "agent", agent: { agentId, conversationId: null } },
      true,
    );
    const [check] = await checks(root);
    expect(check).toMatchObject({ action: "commit", outcome: "held", checkId: lateCheck });
    expect(check).not.toHaveProperty("failedOpenCause");
  });

  it("records a check finished past the hook's wait whose launch records do not read", async () => {
    const root = await repository(29);
    // The commit already ran, so nothing is held; the same check in time refuses it.
    expect((await lateCommitCheck(root, { status: "unreadable" })).held).toBeNull();
    const recorded = await checks(root);
    expect((await lateCommitCheck(root, { status: "unreadable" }, true)).held).toEqual(
      expect.objectContaining({ text: expect.stringContaining("The commit did not run.") }),
    );
    expect(recorded).toMatchObject([
      {
        actor: "unmanaged",
        action: "commit",
        enforcementPoint: "provider_hook",
        outcome: "failed_open",
        failedOpenCause: "session_unreadable",
        checkId: lateCheck,
      },
    ]);
  });

  it("leaves the marker, naming the provider hook, where the store cannot be written", async () => {
    const root = await repository(19);
    await answer(root, merge(root));
    expect(await readFile(resolve(root, ".git/lervo/failed-open"), "utf8")).toBe(
      `merge provider_hook 2026-12-01T09:00:00Z deadline ${mergeCheck}\n`,
    );
  });

  /** What the hook adds to a call's context. */
  const added = (output: string): string =>
    (JSON.parse(output) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput
      .additionalContext;
  /** A directory where the marker file goes, so no line can be appended to it. */
  const blockMarker = (root: string) =>
    mkdir(resolve(root, ".git/lervo/failed-open"), { recursive: true });

  it("says with a code when neither the store nor the marker keeps the check (pli_86e9bc18)", async () => {
    const root = await repository(19);
    await blockMarker(root);
    const output = await answer(root, merge(root));
    expect(added(output)).toMatch(
      /^knowledge_gate_unrecorded \(Error:EISDIR\): Lervo did not finish checking this merge/u,
    );
    // The call still runs, and the failure's own message, which names a path, is not shown.
    expect(output).not.toContain("permissionDecision");
    expect(output).not.toContain("failed-open");
    expect(await checks(root)).toEqual([]);
  });

  it("names each action of the call that left no record once", async () => {
    const root = await repository(19);
    await blockMarker(root);
    const command = "git commit -m a && git commit -m b && gh pr merge 878 --merge";
    const said = added(await answer(root, { ...merge(root), toolInput: { command } }));
    expect(said.match(/checking this \w+/gu)).toEqual([
      "checking this commit",
      "checking this merge",
    ]);
  });

  /**
   * Records a merge whose record has no time left: the clock the record's second is counted from
   * reads long past, so the store, which could take the record here, is not waited for.
   */
  const recordedLate = async (root: string) => {
    const clock = vi.spyOn(performance, "now").mockReturnValueOnce(-1_000_000);
    try {
      return await recordUncheckedActions(
        root,
        [{ kind: "action", action: "merge" }],
        now,
        "deadline",
        () => mergeCheck,
      );
    } finally {
      clock.mockRestore();
    }
  };

  it("says so when the record runs out of time and the marker does not take it either", async () => {
    const root = await repository();
    await blockMarker(root);
    expect(await recordedLate(root)).toEqual([
      expect.stringMatching(/^knowledge_gate_unrecorded \(Error:EISDIR\): /u),
    ]);
  });

  it("says nothing when the marker takes a record that ran out of time", async () => {
    const root = await repository();
    expect(await recordedLate(root)).toEqual([]);
    expect(await checks(root)).toEqual([]);
    expect(await readFile(resolve(root, ".git/lervo/failed-open"), "utf8")).toBe(
      `merge provider_hook 2026-12-01T09:00:00Z deadline ${mergeCheck}\n`,
    );
  });

  it("says so where no Git directory can hold the marker", async () => {
    const outside = await mkdtemp(resolve(tmpdir(), "lervo-no-git-"));
    const merging = [{ kind: "action", action: "merge" }] as const;
    expect(
      await recordUncheckedActions(outside, merging, now, "deadline", () => mergeCheck),
    ).toEqual([expect.stringMatching(/^knowledge_gate_unrecorded \(no_git_directory\): /u)]);
  });

  it("says nothing of a record for a call that runs no action the gate checks", async () => {
    const root = await repository(19);
    await blockMarker(root);
    const read = { toolName: "Read", toolInput: { file_path: "apps/a.ts" } };
    expect(await answer(root, { ...merge(root), ...read })).toMatch(onlyUnlooked);
  });
});

describe("a pre-tool hook while another process holds the knowledge store (ADR-0855)", () => {
  /** The hook's own time, which the store's 5 second default wait would outlast. */
  const HOOK_TIME_MS = 3_000;
  const merge = { command: "gh pr merge 878 --merge" };

  /** Runs `call` while another connection holds the store's one writer; answers its time too. */
  async function whileLocked<T>(root: string, call: () => Promise<T>) {
    await checks(root);
    const path = resolve(await knowledgeStoreDirectoryOf(root), "events.sqlite");
    const writer = new DatabaseSync(path);
    writer.exec("BEGIN IMMEDIATE");
    const started = performance.now();
    try {
      return { answer: await call(), took: performance.now() - started };
    } finally {
      writer.exec("ROLLBACK");
      writer.close();
    }
  }
  /** The next call in the checkout, which records what the marker keeps. */
  const nextCall = (root: string) => tool(root, "Read", { file_path: "apps/a.ts" });

  it("refuses a merge whose session does not read, and records the check once", async () => {
    const root = await repository(29);
    await launched();
    await corruptLaunchRecords();
    const { answer, took } = await whileLocked(root, () => tool(root, "Bash", merge));
    expect(took).toBeLessThan(HOOK_TIME_MS);
    expect(answer.hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
    const reason = answer.hookSpecificOutput!.permissionDecisionReason!;
    expect(reason).toMatch(/^knowledge_gate_session_unreadable: /u);
    expect(reason).toContain("knowledge_check_kept");
    expect(await checks(root)).toEqual([]);
    await nextCall(root);
    expect(await checks(root)).toMatchObject([
      { action: "merge", outcome: "failed_open", failedOpenCause: "session_unreadable" },
    ]);
  });

  it("holds a commit the session has not acknowledged the rules for, and records it once", async () => {
    const root = await repository(29);
    await launched();
    await sessionBeforeChange(root);
    await changePathRule(root);
    const { answer, took } = await whileLocked(root, () =>
      tool(root, "Bash", { command: "git commit -m a" }),
    );
    expect(took).toBeLessThan(HOOK_TIME_MS);
    expect(answer.hookSpecificOutput).toMatchObject({ permissionDecision: "deny" });
    expect(answer.hookSpecificOutput!.permissionDecisionReason).toContain(
      "knowledge_delivery_unrecorded",
    );
    await nextCall(root);
    expect(await checks(root)).toMatchObject([{ action: "commit", outcome: "held" }]);
  });

  it("still refuses when the marker cannot keep the check either, and says it has no record", async () => {
    const root = await repository(29);
    await launched();
    await corruptLaunchRecords();
    await writeFile(resolve(root, ".git/lervo"), "");
    const { answer } = await whileLocked(root, () => tool(root, "Bash", merge));
    const { permissionDecision, permissionDecisionReason } = answer.hookSpecificOutput!;
    expect(permissionDecision).toBe("deny");
    expect(permissionDecisionReason).toMatch(/^knowledge_gate_session_unreadable: /u);
    expect(permissionDecisionReason).toMatch(/knowledge_gate_unrecorded, Error:\w+/u);
    expect(await checks(root)).toEqual([]);
  });

  it("refuses nothing for an unreadable session where the store takes no acknowledgement", async () => {
    const root = await repository(19);
    await launched();
    await corruptLaunchRecords();
    // The call may still be answered with rules of its own; no refusal names the session.
    expect(JSON.stringify(await tool(root, "Bash", merge))).not.toContain("knowledge_gate_");
  });

  it("keeps no check for a store that takes no check events", async () => {
    const root = await repository(19);
    await launched();
    expect(JSON.stringify(await tool(root, "Bash", merge))).not.toContain("knowledge_check_kept");
    await expect(access(resolve(root, ".git/lervo/unrecorded-checks"))).rejects.toThrow();
  });

  it("gives a write its rules, and says that it could not record giving them", async () => {
    const root = await repository(29);
    await launched();
    const { answer, took } = await whileLocked(root, () =>
      tool(root, "Write", { file_path: "apps/cli/src/a.ts", content: "" }),
    );
    expect(took).toBeLessThan(HOOK_TIME_MS);
    // A write that is first given its rules is refused with them, for the agent to make it again.
    const text = answer.hookSpecificOutput!.permissionDecisionReason!;
    expect(text).toContain(pathRule);
    expect(text.match(/knowledge_delivery_unrecorded/gu)).toHaveLength(1);
    expect(await deliveries(root)).toEqual([]);
  });

  it("keeps a check that could not finish once, within the time its record has", async () => {
    const root = await repository(29);
    const merging = [{ kind: "action", action: "merge" }] as const;
    const { answer, took } = await whileLocked(root, () =>
      recordUncheckedActions(root, merging, now, "deadline", () => "chk"),
    );
    expect(answer).toEqual([]);
    expect(took).toBeLessThan(1_000);
    expect(await readFile(resolve(root, ".git/lervo/failed-open"), "utf8")).toBe(
      "merge provider_hook 2026-12-01T09:00:00Z deadline chk\n",
    );
  });

  it("writes no second record once its caller went on and kept the check itself", async () => {
    const root = await repository(29);
    const failure = { cause: "deadline", checkId: "chk" } as const;
    const bounds = { abandoned: AbortSignal.abort() };
    expect(
      await recordFailedOpenCheck(root, "merge", "provider_hook", now, failure, bounds),
    ).toBeNull();
    expect(await checks(root)).toEqual([]);
    await expect(access(resolve(root, ".git/lervo/failed-open"))).rejects.toThrow();
  });
});

describe("digests, not version numbers, once the store holds the rules", () => {
  const rule = `---\nlervo:\n  durableInstruction:\n    ruleId: ${pathRule}\n---\n\n# Keep CLI modules small\n\nSplit CLI modules by responsibility.\n`;

  async function inStore<T>(root: string, action: Parameters<typeof withStore<T>>[1]) {
    return withStore(root, action);
  }

  async function withStore<T>(
    root: string,
    action: (storage: Awaited<ReturnType<typeof openKnowledgeStoreStorage>>) => Promise<T>,
  ): Promise<T> {
    const storage = await openKnowledgeStoreStorage(root);
    try {
      return await action(storage);
    } finally {
      await storage.close();
    }
  }

  async function write(
    storage: Awaited<ReturnType<typeof openKnowledgeStoreStorage>>,
    letter: string,
    baseVersion: number,
    itemId: string,
    kind: "owner_rule" | "learned_skill",
    text: string,
  ) {
    const bytes = new TextEncoder().encode(text);
    await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${letter.repeat(24)}`,
        origin: "owner",
        baseVersion,
        afterRequestIds: [],
        changes: [{ itemId, kind, contentHash: sha256(bytes) }],
      },
      contents: new Map([[sha256(bytes), bytes]]),
      writer: "local",
    });
  }

  it("holds nothing for a version that changes only rebuildable items, and holds a profile change", async () => {
    const root = await repository();
    await launched();
    await inStore(root, async (storage) => {
      await write(storage, "1", 0, pathRule, "owner_rule", rule);
      storage.events.append({
        eventId: "evt_knowledgemigrated09",
        projectId: storage.manifest.projectId,
        runId: "run_knowledgemigrate9",
        sessionId: "ses_knowledgemigrate9",
        type: "knowledge.migration.recorded",
        schemaVersion: 20,
        occurredAt: "2026-12-01T08:00:00.000Z",
        actor: { kind: "system" },
        policyVersion: sha256("lervo.knowledge-store.v1"),
        payload: {
          projectId: storage.manifest.projectId,
          repositoryId: storage.manifest.projectId,
          planId: `kmp_${"9".repeat(24)}`,
          phase: "applied",
          itemCount: 1,
          planDigest: sha256("plan"),
          storeVersion: 1,
          occurredAt: "2026-12-01T08:00:00.000Z",
        },
      });
      await acknowledgeKnowledge(storage, {
        sessionDigest: sha256(session),
        agentId,
        version: 1,
        appliedRuleIds: [],
        checkoutRuleSetDigest: sha256("unused in store authority"),
        checkoutRules: [],
      });
      await write(
        storage,
        "2",
        1,
        `skill_${"e".repeat(24)}`,
        "learned_skill",
        "# Review\n\nRead it twice.\n",
      );
    });
    const check = () =>
      checkKnowledgeAction({
        workingDirectory: root,
        action: "commit",
        enforcementPoint: "git_hook",
        environment: agentEnvironment(),
        now,
      });
    // v2 changed a skill only: the session's acknowledgement of v1 still holds.
    expect((await check()).outcome).toBe("allowed");
    await inStore(root, (storage) =>
      changeKnowledgeRule(storage, {
        ruleId: pathRule,
        request: {
          kind: "state",
          toState: "dormant",
          reason: "scope_unmatched",
          by: "lervo",
          evidenceRefs: ["evt_lastmatch01"],
        },
      }),
    );
    // A profile change moves the delivery set, not the rule text.
    expect((await check()).outcome).toBe("held");
    const [allowed, held] = await checks(root);
    expect(allowed).toMatchObject({ outcome: "allowed" });
    expect(allowed!.acknowledgedRuleSetDigest).toBe(allowed!.currentRuleSetDigest);
    expect(held).toMatchObject({ outcome: "held" });
    expect(held!.acknowledgedRuleSetDigest).toBe(held!.currentRuleSetDigest);
  });
});

describe("a Git hook's gate that finishes after the hook stopped waiting (ADR-0855)", () => {
  const CHECK_ID = "lervo-gate.AbCdEf0123";

  /** Runs the gate for a commit with a claim under the checkout's Git directory. */
  async function gate(root: string, hookGaveUp: boolean) {
    const directory = resolve(root, ".git/lervo/checks");
    await mkdir(directory, { recursive: true });
    const claim = resolve(directory, CHECK_ID);
    if (hookGaveUp) await symlink("deadline", claim);
    const output = io(root);
    const status = await runKnowledgeGate(
      ["--action", "commit", "--claim", claim, "--root", root],
      output.value,
      agentEnvironment(),
      now,
    );
    return { status, stderr: output.stderr, claim };
  }

  it("holds in time when it takes the claim, and leaves the claim for the hook to remove", async () => {
    const root = await repository(29);
    await launched();
    await sessionBeforeChange(root);
    await changePathRule(root);
    const ran = await gate(root, false);
    expect(ran.status).toBe(GATE_HELD_EXIT);
    // The link names the decision, so a hook at its deadline acts on it without waiting; the
    // reason is in the output before it, and only once.
    expect(await readlink(ran.claim)).toBe("held");
    expect(ran.stderr.join("").split("The commit did not run.")).toHaveLength(2);
    // Decided in time, it names the claim's check ID, so the hook's record of the same check
    // counts as the same action (ADR-0855).
    const [check] = await checks(root);
    expect(check).toMatchObject({ action: "commit", outcome: "held", checkId: CHECK_ID });
    // The commit did not run, so no document check applies to it.
    expect(await readDocumentFreshnessUncheckedChanges(root)).toEqual([]);
  });

  it("records the hold it decided as late, holds nothing, and removes the hook's claim", async () => {
    const root = await repository(29);
    await launched();
    await sessionBeforeChange(root);
    await changePathRule(root);
    await writeFile(resolve(root, "staged.txt"), "a change to commit\n");
    execFileSync("git", ["-C", root, "add", "staged.txt"]);
    const ran = await gate(root, true);
    // The commit already ran: holding now would refuse nothing, so the gate only records.
    expect(ran.status).toBe(0);
    expect(ran.stderr.join("")).not.toContain("did not run");
    await expect(readlink(ran.claim)).rejects.toThrow();
    expect(await checks(root)).toMatchObject([
      {
        actor: "agent",
        action: "commit",
        enforcementPoint: "git_hook",
        outcome: "failed_open",
        failedOpenCause: "deadline",
        lateOutcome: "held",
        checkId: CHECK_ID,
      },
    ]);
    // It ran, so its documents are checked too; this repository has no relation web to check with.
    expect(await readDocumentFreshnessUncheckedChanges(root)).toHaveLength(1);
  });

  it("names an allowed decision in the claim it takes in time", async () => {
    const root = await repository(29);
    await launched();
    await sessionStart(root, "startup");
    const ran = await gate(root, false);
    expect(ran.status).toBe(0);
    expect(await readlink(ran.claim)).toBe("allowed");
    expect(await checks(root)).toMatchObject([{ action: "commit", outcome: "allowed" }]);
  });

  it("leaves the session as it was when it decides late, so its next act is held and told", async () => {
    const root = await repository(29);
    await launched();
    await sessionBeforeChange(root);
    await changePathRule(root);
    const before = await readTerminalKnowledgeSession(root, "claude", session);
    await gate(root, true);
    expect(await readTerminalKnowledgeSession(root, "claude", session)).toEqual(before);
    // The same check in time tells the session, so the comparison above can see a write.
    await gate(root, false);
    expect(await readTerminalKnowledgeSession(root, "claude", session)).not.toEqual(before);
  });

  it("refuses in time a commit whose launch records do not read, with its code, once", async () => {
    const root = await repository(29);
    await corruptLaunchRecords();
    await writeFile(resolve(root, "staged.txt"), "a change to commit\n");
    execFileSync("git", ["-C", root, "add", "staged.txt"]);
    const ran = await gate(root, false);
    expect(ran.status).toBe(GATE_HELD_EXIT);
    expect(await readlink(ran.claim)).toBe("held");
    expect(ran.stderr).toHaveLength(1);
    expect(ran.stderr[0]).toMatch(
      /^knowledge_gate_session_unreadable: .*The commit did not run\. Run it again;/u,
    );
    expect(await checks(root)).toMatchObject([
      { outcome: "failed_open", failedOpenCause: "session_unreadable", checkId: CHECK_ID },
    ]);
    // The commit did not run, so no document check applies to it.
    expect(await readDocumentFreshnessUncheckedChanges(root)).toEqual([]);
  });

  it("lets a person's commit run while the launch records do not read", async () => {
    const root = await repository(29);
    await corruptLaunchRecords();
    const output = io(root);
    expect(
      await runKnowledgeGate(
        ["--action", "commit", "--root", root],
        output.value,
        agentEnvironment({}),
        now,
      ),
    ).toBe(0);
    expect(output.stderr.join("")).not.toContain("knowledge_gate_session_unreadable");
    expect(await checks(root)).toMatchObject([{ actor: "unmanaged", outcome: "allowed" }]);
  });

  it("records a late check whose launch records do not read under the hook's check ID", async () => {
    const root = await repository(29);
    await corruptLaunchRecords();
    const ran = await gate(root, true);
    expect(ran.status).toBe(0);
    expect(ran.stderr.join("")).not.toContain("did not run");
    await expect(readlink(ran.claim)).rejects.toThrow();
    // Finished late without deciding: counted as finished, not as a check that never did.
    expect(await checks(root)).toMatchObject([
      {
        action: "commit",
        enforcementPoint: "git_hook",
        outcome: "failed_open",
        failedOpenCause: "session_unreadable",
        checkId: CHECK_ID,
      },
    ]);
  });

  it("refuses a claim whose name is not a check ID", async () => {
    const root = await repository(29);
    const output = io(root);
    expect(
      await runKnowledgeGate(
        ["--action", "commit", "--claim", resolve(root, "no check ID"), "--root", root],
        output.value,
        agentEnvironment(),
        now,
      ),
    ).toBe(1);
    expect(output.stderr.join("")).toMatch(
      /^knowledge_gate_claim_invalid: --claim names a file whose name is a check ID\./u,
    );
    expect(await checks(root)).toEqual([]);
  });

  it("names the error of a check that failed before it decided", async () => {
    const root = await repository(29);
    expect(await checks(root)).toEqual([]);
    await writeFile(resolve(await knowledgeStoreDirectoryOf(root), "events.sqlite"), "no store");
    const output = io(root);
    expect(
      await runKnowledgeGate(["--action", "commit", "--root", root], output.value, {}, now),
    ).toBe(0);
    expect(output.stderr.join("")).toMatch(
      /^knowledge_gate_check_failed: Lervo could not read .* \(\w+(:\w+)?\)\. No AI session runs this commit, .* the commit goes on\./mu,
    );
    expect(await readFile(resolve(root, ".git/lervo/failed-open"), "utf8")).toBe(
      "commit git_hook 2026-12-01T09:00:00Z check_failed\n",
    );
  });

  const refusal =
    /^knowledge_gate_check_failed: Lervo could not check .* its check failed \(\w+(:\w+)?\)\. The commit is refused/gmu;
  const marked = (root: string) => readFile(resolve(root, ".git/lervo/failed-open"), "utf8");
  /** A repository whose knowledge store is no database, so its check fails. */
  async function unread() {
    const root = await repository(29);
    await checks(root);
    await writeFile(resolve(await knowledgeStoreDirectoryOf(root), "events.sqlite"), "no store");
    return root;
  }

  it("refuses an AI session's commit whose check failed, naming the error, and records the cause", async () => {
    const plain = await unread();
    const output = io(plain);
    expect(
      await runKnowledgeGate(
        ["--action", "commit", "--root", plain],
        output.value,
        agentEnvironment(),
        now,
      ),
    ).toBe(3);
    expect(output.stderr.join("").match(refusal)).toHaveLength(1);
    expect(await marked(plain)).toBe("commit git_hook 2026-12-01T09:00:00Z check_failed\n");
  });

  it("publishes that refusal as held under a hook's claim", async () => {
    const claimed = await unread();
    const held = await gate(claimed, false);
    expect(held.status).toBe(3);
    expect(held.stderr.join("").match(refusal)).toHaveLength(1);
    expect(await readlink(held.claim)).toBe("held");
    expect(await marked(claimed)).toBe(
      `commit git_hook 2026-12-01T09:00:00Z check_failed ${CHECK_ID}\n`,
    );
  });

  it("refuses nothing past the hook's wait, as the commit has run", async () => {
    const late = await unread();
    const ran = await gate(late, true);
    expect(ran.status).toBe(0);
    expect(ran.stderr.join("")).not.toContain("is refused");
    expect(await marked(late)).toBe(
      `commit git_hook 2026-12-01T09:00:00Z check_failed ${CHECK_ID}\n`,
    );
  });
});

describe("the failed-open marker's cause and check ID (ADR-0855)", () => {
  it("replays the cause, the check ID, and a late outcome into a store at schema 29", async () => {
    const root = await repository(29);
    await leaveFailedOpenMarker(root, "push", "git_hook", new Date("2026-12-01T08:00:00.000Z"), {
      cause: "deadline",
      checkId: "lervo-gate.AbCdEf0123",
      lateOutcome: "allowed",
    });
    await leaveFailedOpenMarker(root, "claim", "lervo_cli", new Date("2026-12-01T08:00:01.000Z"), {
      cause: "check_failed",
    });
    expect(await readFile(resolve(root, ".git/lervo/failed-open"), "utf8")).toBe(
      "push git_hook 2026-12-01T08:00:00Z deadline lervo-gate.AbCdEf0123 allowed\n" +
        "claim lervo_cli 2026-12-01T08:00:01Z check_failed\n",
    );
    await checkKnowledgeAction({
      workingDirectory: root,
      action: "commit",
      enforcementPoint: "git_hook",
      environment: {},
      now,
    });
    const [push, claim] = await checks(root);
    expect(push).toMatchObject({
      outcome: "failed_open",
      failedOpenCause: "deadline",
      checkId: "lervo-gate.AbCdEf0123",
      lateOutcome: "allowed",
    });
    expect(claim).toMatchObject({ outcome: "failed_open", failedOpenCause: "check_failed" });
    expect(claim).not.toHaveProperty("checkId");
  });

  it("replays no line whose late outcome is not one a check decides", async () => {
    const root = await repository(29);
    await mkdir(resolve(root, ".git/lervo"), { recursive: true });
    await writeFile(
      resolve(root, ".git/lervo/failed-open"),
      "push git_hook 2026-12-01T08:00:00Z deadline lervo-gate.AbCdEf0123 unknown\n",
    );
    const checked = await checkKnowledgeAction({
      workingDirectory: root,
      action: "commit",
      enforcementPoint: "git_hook",
      environment: {},
      now,
    });
    // The replay reads past the line and finishes; it records nothing a writer never leaves.
    expect(checked.replayFailure).toBeNull();
    expect((await checks(root)).filter((check) => check.action === "push")).toEqual([]);
  });

  it("keeps the cause and check ID of a non-deadline line but drops a late outcome it names", async () => {
    const root = await repository(29);
    await mkdir(resolve(root, ".git/lervo"), { recursive: true });
    // Only a check that missed its deadline finishes late; no Lervo writer leaves this line.
    await writeFile(
      resolve(root, ".git/lervo/failed-open"),
      "push git_hook 2026-12-01T08:00:00Z gate_failed lervo-gate.AbCdEf0123 allowed\n",
    );
    await checkKnowledgeAction({
      workingDirectory: root,
      action: "commit",
      enforcementPoint: "git_hook",
      environment: {},
      now,
    });
    const pushes = (await checks(root)).filter((check) => check.action === "push");
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({
      outcome: "failed_open",
      failedOpenCause: "gate_failed",
      checkId: "lervo-gate.AbCdEf0123",
    });
    expect(pushes[0]).not.toHaveProperty("lateOutcome");
  });

  it("keeps the record of a store below schema 29 without the fields it cannot read", async () => {
    const root = await repository();
    await leaveFailedOpenMarker(root, "push", "git_hook", new Date("2026-12-01T08:00:00.000Z"), {
      cause: "deadline",
      checkId: "lervo-gate.AbCdEf0123",
    });
    await checkKnowledgeAction({
      workingDirectory: root,
      action: "commit",
      enforcementPoint: "git_hook",
      environment: {},
      now,
    });
    const [push] = await checks(root);
    expect(push).toMatchObject({ action: "push", outcome: "failed_open" });
    expect(push).not.toHaveProperty("failedOpenCause");
    expect(push).not.toHaveProperty("checkId");
  });
});
