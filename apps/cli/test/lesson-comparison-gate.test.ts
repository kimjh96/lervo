import { appendFile } from "node:fs/promises";
import { resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import {
  readLessonComparisonTurns,
  writeLessonComparisonTrial,
} from "@lervo/repository-knowledge-runtime";
import { expect, it } from "vitest";

import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import {
  readTerminalKnowledgeSession,
  writeTerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";
import { openTerminalTurn } from "../src/terminal-open-turns.js";
import { commitRule, repository, sessionStart, tool } from "./knowledge-delivery-fixture.js";

const SESSION = "session-1";
/** A turn the trial `trial-1` compares. */
const TURN = "evt_turn0000";

/** An agent's session that holds a lesson, in a repository whose commits a rule covers. */
async function sessionInTrial() {
  const root = await repository();
  const now = new Date();
  await recordHostedLaunch(hostedLaunchRecordsPath(), {
    schemaVersion: 1,
    workspaceId: `wsp_${"e".repeat(24)}`,
    sessionId: SESSION,
    provider: "claude",
    projectId: "prj_knowledgedeliv1",
    branch: "main",
    conversationMode: "native",
    argumentDigest: `sha256:${"0".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: now.toISOString(),
    agentId: `agt_${"d".repeat(24)}`,
  });
  await sessionStart(root, "startup");
  const kept = await readTerminalKnowledgeSession(root, "claude", SESSION);
  await writeTerminalKnowledgeSession(root, "claude", SESSION, {
    ...kept,
    delivered: { ...kept.delivered, [`memory_${"a".repeat(24)}`]: `sha256:${"b".repeat(64)}` },
  });
  await writeLessonComparisonTrial(root, {
    id: "trial-1",
    startedAt: new Date(now.getTime() - 1_000).toISOString(),
    endsAt: new Date(now.getTime() + 3_600_000).toISOString(),
  });
  await openTerminalTurn(root, {
    provider: "claude",
    providerSessionDigest: sha256(`claude\0${SESSION}`),
    providerTurnDigest: null,
    contextEventId: TURN,
    openedAt: now.toISOString(),
  });
  return root;
}

it("never holds again a changed step the rule check refused after its hold (ADR-0928)", async () => {
  const root = await sessionInTrial();
  const transcript = resolve(root, "session.jsonl");
  let sent = 0;
  const commit = async (message: string) => {
    sent += 1;
    const id = `toolu_${sent}`;
    const line = {
      type: "assistant",
      message: { id: `msg_${sent}`, content: [{ type: "tool_use", id }] },
    };
    await appendFile(transcript, `${JSON.stringify(line)}\n`);
    const answer = await tool(
      root,
      "Bash",
      { command: `git commit -m '${message}'` },
      { transcript_path: transcript, tool_use_id: id },
    );
    const { permissionDecision, permissionDecisionReason } = answer.hookSpecificOutput ?? {};
    if (permissionDecision !== "deny") return "runs";
    return permissionDecisionReason?.includes("ADR-0928") ? "lessons" : permissionDecisionReason;
  };
  const holds = async () => (await readLessonComparisonTurns(root, "trial-1")).turns[0]!.holds;

  expect(await commit("feat: a")).toBe("lessons");
  expect(await commit("feat: b")).toContain(commitRule);
  expect(await holds()).toMatchObject([{ state: "waiting", answer: null }]);
  expect(await commit("feat: b")).toBe("runs");
  expect(await holds()).toMatchObject([
    { state: "sent_changed", answer: { toolUseId: "toolu_3" } },
  ]);
  expect(await commit("feat: b")).toBe("runs");
});
