import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  hostedLaunchRecordsPath,
  recordHostedLaunch,
  type HostedLaunchRecord,
} from "../src/hosted-launch-records.js";
import {
  dropPendingStart,
  pendingStart,
  recordPendingStart,
  AGENT_STARTS_PER_HOUR,
  PENDING_START_LIMIT,
} from "../src/room-starts.js";
import { startAgentConversation } from "../src/workspace-agent-start.js";
import type { StartedWork } from "../src/workspace-start-work.js";

const agent = `agt_${"c".repeat(24)}`;
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function state(): Promise<{ environment: NodeJS.ProcessEnv; directory: string }> {
  const directory = await mkdtemp(join(tmpdir(), "lervo-agent-start-"));
  directories.push(directory);
  return {
    environment: { ...process.env, LERVO_USER_STATE_DIRECTORY: directory, LERVO_AGENT_ID: agent },
    directory,
  };
}

const options = {
  instruction: "Fix the retry budget.",
  repository: "prj_x",
  startedBy: agent,
  doneWhen: "The budget is fixed.",
  from: "none",
};

describe("an agent starting a conversation", () => {
  it("starts only as the calling session's own agent", async () => {
    const { environment } = await state();
    await expect(
      startAgentConversation(options, { ...environment, LERVO_AGENT_ID: `agt_${"d".repeat(24)}` }),
    ).rejects.toMatchObject({ code: "agent_not_caller" });
    await expect(
      startAgentConversation(options, { ...environment, LERVO_AGENT_ID: undefined }),
    ).rejects.toMatchObject({ code: "agent_not_caller" });
  });

  it("starts at most twelve conversations an hour, a backstop against a runaway loop", async () => {
    expect(AGENT_STARTS_PER_HOUR).toBe(12);
    const { environment } = await state();
    const now = new Date("2026-11-27T12:00:00.000Z");
    for (let index = 0; index < AGENT_STARTS_PER_HOUR; index += 1)
      await recordHostedLaunch(hostedLaunchRecordsPath(environment), {
        schemaVersion: 1,
        workspaceId: `wsp_${index}`,
        sessionId: `s${index}`,
        provider: "claude",
        projectId: "prj_x",
        branch: "lervo/x",
        conversationMode: "native",
        argumentDigest: `sha256:${"0".repeat(64)}`,
        settingsDigest: null,
        mcpConfigDigest: null,
        preparedAt: new Date(now.getTime() - (index + 1) * 60_000).toISOString(),
        agentId: agent,
        startedBy: agent,
      } satisfies HostedLaunchRecord);
    await expect(startAgentConversation(options, environment, now)).rejects.toMatchObject({
      code: "conversation_start_limited",
    });
  });

  it("asks whether its lead may be given the work on the provider the conversation runs on", async () => {
    const { environment } = await state();
    const asked: StartedWork[] = [];
    const refused = new Error("refused before anything is prepared");
    const gives = async (work: StartedWork) => {
      asked.push(work);
      throw refused;
    };
    await expect(
      startAgentConversation({ ...options, provider: "codex" }, environment, new Date(), gives),
    ).rejects.toBe(refused);
    await expect(startAgentConversation(options, environment, new Date(), gives)).rejects.toBe(
      refused,
    );
    // Without --provider, the conversation runs on the default, which the check reads itself.
    expect(asked.map((work) => work.provider)).toEqual(["codex", undefined]);
    expect(asked.map((work) => work.agentId)).toEqual([agent, agent]);
  });
});

describe("pending starts", () => {
  it("keeps each start until it opens, however long that takes, and the newest of very many", async () => {
    const { directory } = await state();
    const path = join(directory, "room-starts.json");
    const start = (index: number) => ({
      workspaceId: `wsp_${index}`,
      agentId: agent,
      title: `Work ${index}`,
      text: `Do ${index}.`,
      preparedAt: "2026-01-01T12:00:00.000Z",
    });
    await recordPendingStart(path, start(0));
    await recordPendingStart(path, start(1));
    expect(await pendingStart(path, "wsp_1", agent)).toMatchObject({ text: "Do 1." });
    expect(await pendingStart(path, "wsp_1", `agt_${"e".repeat(24)}`)).toBeNull();
    await dropPendingStart(path, "wsp_1", agent);
    expect(await pendingStart(path, "wsp_1", agent)).toBeNull();
    for (let index = 2; index < PENDING_START_LIMIT + 2; index += 1)
      await recordPendingStart(path, start(index));
    expect(await pendingStart(path, "wsp_0", agent)).toBeNull();
    expect(await pendingStart(path, "wsp_2", agent)).not.toBeNull();
  });
});
