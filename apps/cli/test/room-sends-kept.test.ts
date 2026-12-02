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

  it("point 5: sends at once cannot share the last place under the hourly limit", async () => {
    for (let index = 1; index < AGENT_SENDS_PER_HOUR; index += 1)
      await recordPendingSend(path, request, at);
    const recorded = await Promise.all(
      Array.from({ length: 4 }, () => recordPendingSend(path, request, at)),
    );
    const held = recorded.map((send) => (send as { held?: { reason: string } } | null)?.held);
    // All four are kept; one takes the last place.
    expect(recorded).not.toContain(null);
    expect(held.filter((hold) => hold === undefined)).toHaveLength(1);
    expect(held.filter((hold) => hold?.reason === "hour")).toHaveLength(3);
  });

  describe("until the provider has it", () => {
    const tool: HostedDecodedEvent = {
      kind: "item",
      content: { kind: "tool_activity", name: "Bash", status: "succeeded", calls: 1 },
      createdAtMs: 1,
    };
    const ended: HostedDecodedEvent = { kind: "status", event: "turn_finished" };
    const send = (number: number, text: string): PendingSend => ({
      ...request,
      text,
      sendId: `snd_${number}`,
      preparedAt: at.toISOString(),
    });

    /** A room where Bora works in `s-bora` and the recipient in `s-mach`, over `waiting`. */
    async function room(waiting: PendingSend[], lead = () => ["agt_mach", "s-mach"]) {
      const settled: string[] = [];
      const tasks: Promise<void>[] = [];
      const sends = {
        load: () =>
          Promise.resolve(waiting.filter((candidate) => !settled.includes(candidate.sendId))),
        settle: (sendId: string) => {
          settled.push(sendId);
          return Promise.resolve();
        },
        // Who leads the conversation now, found again at each offer.
        recipient: () => {
          const [agentId, sessionId] = lead();
          return Promise.resolve({ agentId, sessionId });
        },
      };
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
        sends,
      );
      const idle = async () => {
        while (tasks.length > 0) await Promise.all(tasks.splice(0));
      };
      link.opened("d1", "s-bora", true);
      link.opened("d2", "s-mach", true);
      await idle();
      link.output("d1", "s-bora", [tool]);
      await idle();
      /** Ends a turn of Bora's and answers what that and the answer after it carried. */
      const offered = async () => {
        const answers = [link.output("d1", "s-bora", [ended])];
        await idle();
        answers.push(link.output("d1", "s-bora", [tool]));
        await idle();
        return answers.flatMap((answer) => answer.deliveries ?? []);
      };
      return { link, idle, offered, settled };
    }

    it("point 4: settles a send only once the provider shows it has it", async () => {
      const { link, idle, offered, settled } = await room([send(1, "Review step 1.")]);
      const [delivery] = await offered();
      expect(delivery?.sessionId).toBe("s-mach");
      expect(settled).toEqual([]);
      link.sent("d2", "s-mach", delivery?.deliveryId, []);
      await idle();
      // The session host asked for the bytes. Nothing is written yet.
      expect(settled).toEqual([]);
      link.output("d2", "s-mach", [tool]);
      await idle();
      expect(settled).toEqual(["snd_1"]);
    });

    it("keeps a send whose write failed after decoder.send", async () => {
      const { link, idle, offered, settled } = await room([send(1, "Review step 1.")]);
      const [delivery] = await offered();
      link.sent("d2", "s-mach", delivery?.deliveryId, []);
      link.closed("d2", "s-mach");
      await idle();
      expect(settled).toEqual([]);
    });

    it("sends 13 held sends in full, over more than one batch", async () => {
      const texts = Array.from({ length: 13 }, (_, number) => `Step ${number}: ${"x".repeat(20)}.`);
      const { link, idle, offered, settled } = await room(
        texts.map((text, number) => send(number, text)),
      );
      const first = await offered();
      expect(first).toHaveLength(1);
      const carried = texts.filter((text) => first[0]?.text.includes(text));
      // The oldest go first, so a later batch never holds older work.
      expect(carried).toEqual(texts.slice(0, 12));
      link.sent("d2", "s-mach", first[0]?.deliveryId, []);
      link.output("d2", "s-mach", [tool, ended]);
      await idle();
      expect(settled).toHaveLength(12);
      const second = await offered();
      expect(second.map((delivery) => delivery.text).join()).toContain(texts[12]);
    });

    it("offers no delivery over 65,536 characters, and keeps the message", async () => {
      const { offered, settled } = await room([send(1, "x".repeat(200_000))]);
      const deliveries = await offered();
      expect(deliveries.length).toBeGreaterThan(0);
      for (const delivery of deliveries) expect(delivery.text.length).toBeLessThanOrEqual(65_536);
      expect(settled).toEqual([]);
    });

    it("sends to the lead the conversation has at release", async () => {
      const { offered } = await room([send(1, "Review step 1.")], () => ["agt_new", "s-new"]);
      expect(await offered()).toMatchObject([{ agentId: "agt_new", sessionId: "s-new" }]);
    });

    it("offers a batch again unchanged after a new send arrives", async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: at });
      try {
        const waiting = [send(1, "Review step 1.")];
        const { offered } = await room(waiting);
        const [first] = await offered();
        waiting.push(send(2, "Then step 2."));
        vi.setSystemTime(later(6 * 60_000));
        const again = (await offered()).filter(
          (delivery) => delivery.deliveryId === first?.deliveryId,
        );
        expect(again.map((delivery) => delivery.text)).toEqual([first?.text]);
        expect(again).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("between one agent's own conversations", () => {
    const go = async (from: string, to: string) => {
      const result = await sendToConversation(
        { workspaceId: to, from: "agt_mach", text: "Go on." },
        { ...environment, LERVO_AGENT_ID: "agt_mach", LERVO_CONVERSATION_ID: from },
        at,
      );
      return result.status as string;
    };

    it("point 1: queues a fourth send in a row", async () => {
      const sent = [];
      for (const [from, to] of [
        ["a", "b"],
        ["b", "a"],
        ["a", "b"],
        ["b", "a"],
      ] as const)
        sent.push(await go(`wsp_${from}`, `wsp_${to}`));
      expect(sent).toEqual(Array(4).fill("queued"));
    });

    it("queues handoffs to many conversations whose answers came back", async () => {
      const sent = [];
      for (const to of ["b", "c", "d", "e"])
        sent.push(await go("wsp_a", `wsp_${to}`), await go(`wsp_${to}`, "wsp_a"));
      expect(sent).toEqual(Array(8).fill("queued"));
    });

    it("queues corrections the other conversation has not answered", async () => {
      const sent = [];
      for (let index = 0; index < 10; index += 1) sent.push(await go("wsp_a", "wsp_b"));
      expect(sent).toEqual(Array(10).fill("queued"));
    });

    it.each([
      { cycle: ["a", "b"], goOut: 8 },
      { cycle: ["a", "b", "c"], goOut: 9 },
    ])("holds a cycle of $cycle.length after $goOut sends", async ({ cycle, goOut }) => {
      const sent = [];
      for (let index = 0; index <= goOut; index += 1)
        sent.push(
          await go(
            `wsp_${cycle[index % cycle.length]}`,
            `wsp_${cycle[(index + 1) % cycle.length]}`,
          ),
        );
      expect(sent).toEqual([...Array(goOut).fill("queued"), "held"]);
    });
  });
});
