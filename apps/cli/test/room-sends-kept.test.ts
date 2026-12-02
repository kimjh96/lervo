// Work sent to another conversation is never refused and never lost (pli_90aa3fbe).
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RoomLink } from "../src/room-link.js";
import {
  AGENT_SENDS_PER_HOUR,
  pendingSendsOf,
  pendingSendsPath,
  recordOwnerTurn,
  recordPendingSend,
  SELF_SEND_CHAIN_LIMIT,
  type PendingSend,
} from "../src/room-sends.js";
import { sendToConversation } from "../src/workspace-agent-send.js";

// Two conversations that one agent leads, each from its own session.
vi.mock("../src/workspace-launch-service.js", () => ({
  locateWorkspaceSession: () =>
    Promise.resolve({ path: "/records", repositoryRoot: "/repository", previous: { branch: "b" } }),
}));
vi.mock("../src/workspace-participants.js", () => ({
  resolveParticipants: () => Promise.resolve([]),
}));
vi.mock("../src/hosted-conversation-profiles.js", () => ({
  hostedConversationProfilesPath: () => "/profiles",
  ownerConversationTitle: (_path: string, workspaceId: string) => Promise.resolve(workspaceId),
}));
vi.mock("../src/hosted-launch-records.js", async (original) => ({
  ...(await original<typeof import("../src/hosted-launch-records.js")>()),
  isConversationLead: () => true,
  roomSessionRecords: (_path: string, workspaceId: string) =>
    Promise.resolve([{ workspaceId, sessionId: `s-${workspaceId}`, agentId: "agt_mach" }]),
}));

const HOUR_MS = 60 * 60_000;
const at = new Date("2026-12-02T00:00:00.000Z");
const later = (ms: number) => new Date(at.getTime() + ms);
const request = {
  workspaceId: "wsp_mach",
  agentId: "agt_mach",
  sessionId: "s-mach",
  title: "Port the verifier",
  sentBy: "agt_bora",
  text: "Review step 1.",
};

let directory: string;
let environment: NodeJS.ProcessEnv;
let path: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "lervo-room-sends-kept-"));
  environment = { LERVO_USER_STATE_DIRECTORY: directory };
  path = pendingSendsPath(environment);
  // Never the host's own file.
  expect(path.startsWith(directory)).toBe(true);
});
afterEach(() => rm(directory, { recursive: true, force: true }));

describe("work sent to another conversation", () => {
  it("point 1: records a send past the hourly limit instead of refusing it", async () => {
    for (let index = 0; index <= AGENT_SENDS_PER_HOUR; index += 1)
      expect(
        await recordPendingSend(path, { ...request, text: `Step ${index}` }, at),
      ).not.toBeNull();
  });

  it("point 2a: keeps the oldest send when more than 16 wait", async () => {
    for (let index = 0; index < 17; index += 1)
      await recordPendingSend(path, { ...request, text: `Step ${index}` }, at);
    const texts = (await pendingSendsOf(path, "agt_bora", at)).map((send) => send.text);
    expect(texts).toContain("Step 0");
  });

  it("point 2b: keeps a send older than an hour, also through another write", async () => {
    await recordPendingSend(path, request, at);
    const now = later(HOUR_MS + 1);
    expect(await pendingSendsOf(path, "agt_bora", now)).toHaveLength(1);
    await recordOwnerTurn(path, "wsp_other", now);
    expect(await readFile(path, "utf8")).toContain("Review step 1.");
  });

  it("point 3: never writes over a file it cannot read", async () => {
    await writeFile(path, "{ not json: the only copy", { mode: 0o600 });
    await recordPendingSend(path, request, at);
    const files = (await readdir(directory)).filter((name) => !name.includes(".lock"));
    const contents = await Promise.all(
      files.map((name) => readFile(join(directory, name), "utf8")),
    );
    expect(contents.join("\n")).toContain("the only copy");
  });

  it("point 4: settles a send only once its session was written to", async () => {
    const settled: string[] = [];
    const tasks: Promise<void>[] = [];
    const send: PendingSend = { ...request, sendId: "snd_1", preparedAt: at.toISOString() };
    const tool: HostedDecodedEvent = {
      kind: "item",
      content: { kind: "tool_activity", name: "Bash", status: "succeeded", calls: 1 },
      createdAtMs: 1,
    };
    let waiting: PendingSend[] = [];
    const link = new RoomLink(
      () =>
        Promise.resolve({
          workspaceId: "wsp_main",
          projectId: "prj_1",
          agentId: "agt_bora",
          team: [
            { agentId: "agt_bora", displayName: "Bora", roleName: "Product Owner" },
            { agentId: "agt_mach", displayName: "Machining", roleName: "Developer" },
          ],
          sessions: new Map([["agt_bora", "s-bora"]]),
        }),
      (task) => void tasks.push(task),
      () => Promise.resolve([]),
      undefined,
      undefined,
      undefined,
      {
        load: () => Promise.resolve(waiting),
        settle: (sendId) => {
          settled.push(sendId);
          return Promise.resolve();
        },
      },
    );
    link.opened("d1", "s-bora", true);
    link.opened("d2", "s-mach", true);
    await Promise.all(tasks.splice(0));
    waiting = [send];
    link.output("d1", "s-bora", [tool]);
    await Promise.all(tasks.splice(0));
    const handed = link.output("d1", "s-bora", [{ kind: "status", event: "turn_finished" }]);
    const delivery = handed.deliveries?.[0];
    expect(delivery?.sessionId).toBe("s-mach");
    await Promise.all(tasks.splice(0));
    // Handed to the session host only: nobody knows yet that the session received it.
    expect(settled).toEqual([]);
    link.sent("d2", "s-mach", delivery?.deliveryId, []);
    await Promise.all(tasks.splice(0));
    expect(settled).toEqual(["snd_1"]);
  });

  describe("between one agent's own conversations", () => {
    const from = (conversation: string): NodeJS.ProcessEnv => ({
      ...environment,
      LERVO_AGENT_ID: "agt_mach",
      LERVO_CONVERSATION_ID: conversation,
    });
    const work = (workspaceId: string) => ({ workspaceId, from: "agt_mach", text: "Go on." });
    const queuedStatuses = async () => {
      const results = [
        await sendToConversation(work("wsp_b"), from("wsp_a"), at),
        await sendToConversation(work("wsp_a"), from("wsp_b"), at),
      ];
      return results.map((result) => result.status);
    };

    it("point 1: records a send past the loop limit instead of refusing it", async () => {
      expect(await queuedStatuses()).toEqual(["queued", "queued"]);
      await sendToConversation(work("wsp_b"), from("wsp_a"), at);
      await expect(sendToConversation(work("wsp_a"), from("wsp_b"), at)).resolves.toMatchObject({
        status: "held",
      });
    });

    it("point 5: two sends at once cannot both pass the last place under the limit", async () => {
      expect(await queuedStatuses()).toEqual(["queued", "queued"]);
      expect(SELF_SEND_CHAIN_LIMIT).toBe(3);
      const results = await Promise.allSettled(
        Array.from({ length: 4 }, () => sendToConversation(work("wsp_b"), from("wsp_a"), at)),
      );
      const passed = results.filter(
        (result) => result.status === "fulfilled" && result.value.status === "queued",
      );
      expect(passed).toHaveLength(1);
    });
  });
});
