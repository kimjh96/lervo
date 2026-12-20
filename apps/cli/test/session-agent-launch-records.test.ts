import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  HOSTED_LAUNCH_FILE_BYTES,
  hostedLaunchRecordsPath,
  recordHostedLaunch,
} from "../src/hosted-launch-records.js";
import { lookUpCommandSessionAgent, lookUpSessionAgent } from "../src/session-agent.js";

const AGENT = `agt_${"a".repeat(24)}`;
const CONVERSATION = `wsp_${"b".repeat(24)}`;
let environment: NodeJS.ProcessEnv = {};

beforeEach(async () => {
  environment = {
    LERVO_USER_STATE_DIRECTORY: await mkdtemp(resolve(tmpdir(), "lervo-session-agent-")),
  };
});
afterEach(async () => {
  await rm(environment.LERVO_USER_STATE_DIRECTORY!, { recursive: true, force: true });
});

async function launch(
  sessionId: string,
  agentId?: string,
  provider: "claude" | "codex" = "claude",
): Promise<void> {
  await recordHostedLaunch(hostedLaunchRecordsPath(environment), {
    schemaVersion: 1,
    workspaceId: CONVERSATION,
    sessionId,
    provider,
    projectId: "prj_sessionagent01",
    branch: "lervo/session-agent",
    conversationMode: "native",
    argumentDigest: `sha256:${"0".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: new Date().toISOString(),
    ...(agentId === undefined ? {} : { agentId }),
  });
}

describe("lookUpSessionAgent (ADR-0696 part 1)", () => {
  it("names the agent and conversation of the session's launch record", async () => {
    await launch("session-a", AGENT);
    expect(await lookUpSessionAgent("claude", "session-a", environment)).toEqual({
      status: "agent",
      agent: { agentId: AGENT, conversationId: CONVERSATION },
    });
  });

  it("finds none only in a readable answer: no file, no record of the session, or no agent", async () => {
    const none = { status: "none" };
    // No record file at all, such as on a host that never launched a session.
    expect(await lookUpSessionAgent("claude", "session-a", environment)).toEqual(none);
    await launch("session-a", AGENT);
    await launch("session-owner");
    // A readable file with no record of the session.
    expect(await lookUpSessionAgent("claude", "session-b", environment)).toEqual(none);
    // Another provider's session with the same ID is not this one.
    expect(await lookUpSessionAgent("codex", "session-a", environment)).toEqual(none);
    // The session's record names no agent, such as the owner's own conversation.
    expect(await lookUpSessionAgent("claude", "session-owner", environment)).toEqual(none);
  });

  it("reports launch records that do not read as unreadable, never as none", async () => {
    const path = hostedLaunchRecordsPath(environment);
    await launch("session-a", AGENT);
    const { records } = JSON.parse(await readFile(path, "utf8")) as { records: object[] };
    const own = records.at(-1)!;
    const unreadable: [string, () => Promise<void>][] = [
      ["corrupt", () => writeFile(path, "{ not json")],
      [
        "oversized",
        () =>
          writeFile(path, JSON.stringify({ records, pad: "x".repeat(HOSTED_LAUNCH_FILE_BYTES) })),
      ],
      ["not a regular file", () => mkdir(path)],
      ["records not a list", () => writeFile(path, '{"records":{}}')],
      [
        "the session's own record malformed",
        () => writeFile(path, JSON.stringify({ records: [{ ...own, schemaVersion: 2 }] })),
      ],
      [
        "the session's own agent ID malformed",
        () => writeFile(path, JSON.stringify({ records: [{ ...own, agentId: "agt_x" }] })),
      ],
    ];
    for (const [label, make] of unreadable) {
      await rm(path, { recursive: true, force: true });
      await make();
      expect(await lookUpSessionAgent("claude", "session-a", environment), label).toEqual({
        status: "unreadable",
      });
    }
  });

  it("finds no agent for a session another one continues, from a pair Lervo 0.102.9 left", async () => {
    // Lervo 0.102.9 and earlier appended the rotated record and kept the one it continues (ADR-0821).
    await launch("mira-long", AGENT);
    await launch("mira-rotated", AGENT);
    const path = hostedLaunchRecordsPath(environment);
    const { records } = JSON.parse(await readFile(path, "utf8")) as { records: object[] };
    const [long, rotated] = records;
    await writeFile(
      path,
      JSON.stringify({ schemaVersion: 1, records: [long, { ...rotated, continues: "mira-long" }] }),
      { mode: 0o600 },
    );

    expect(await lookUpSessionAgent("claude", "mira-long", environment)).toEqual({
      status: "none",
    });
    expect(await lookUpSessionAgent("claude", "mira-rotated", environment)).toEqual({
      status: "agent",
      agent: { agentId: AGENT, conversationId: CONVERSATION },
    });
  });

  it("reads a file holding JSON null as unreadable instead of throwing", async () => {
    await writeFile(hostedLaunchRecordsPath(environment), "null");
    expect(await lookUpSessionAgent("claude", "session-a", environment)).toEqual({
      status: "unreadable",
    });
  });
});

describe("lookUpCommandSessionAgent", () => {
  const OTHER = `agt_${"c".repeat(24)}`;

  it("finds the agent of whichever named session Lervo launched for one", async () => {
    // A Codex agent launched by a session host restarted inside a Claude session inherits that
    // Claude session's variable, which has no launch record naming an agent.
    await launch("thread-a", AGENT, "codex");
    const codex = { ...environment, CLAUDE_CODE_SESSION_ID: "outer", CODEX_THREAD_ID: "thread-a" };
    expect(await lookUpCommandSessionAgent(codex)).toEqual({
      status: "agent",
      agent: { agentId: AGENT, conversationId: CONVERSATION },
      session: { provider: "codex", providerSessionId: "thread-a" },
    });
    // The outer session is an agent's too: the one LERVO_AGENT_ID names wins.
    await launch("outer", OTHER);
    expect(await lookUpCommandSessionAgent({ ...codex, LERVO_AGENT_ID: AGENT })).toMatchObject({
      session: { provider: "codex", providerSessionId: "thread-a" },
    });
    expect(await lookUpCommandSessionAgent({ ...codex, LERVO_AGENT_ID: OTHER })).toMatchObject({
      session: { provider: "claude", providerSessionId: "outer" },
    });
  });

  it("finds none without a named session or a record naming an agent, and keeps unreadable", async () => {
    expect(await lookUpCommandSessionAgent(environment)).toEqual({ status: "none" });
    expect(await lookUpCommandSessionAgent({ ...environment, CLAUDE_CODE_SESSION_ID: "" })).toEqual(
      { status: "none" },
    );
    const both = { ...environment, CLAUDE_CODE_SESSION_ID: "outer", CODEX_THREAD_ID: "thread-a" };
    expect(await lookUpCommandSessionAgent(both)).toEqual({ status: "none" });
    await writeFile(hostedLaunchRecordsPath(environment), "{ not json");
    expect(await lookUpCommandSessionAgent(both)).toEqual({ status: "unreadable" });
  });
});
