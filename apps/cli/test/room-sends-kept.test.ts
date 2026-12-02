// Work sent to another conversation is never refused for a limit and never lost (ADR-0698).
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RoomLink } from "../src/room-link.js";
import { deliveryDigest } from "../src/room-envelope.js";
import { type RoomTurns, SendDesk } from "../src/room-send-desk.js";
import type { SendOffer } from "../src/room-send-offers.js";
import { placeLongSend } from "../src/room-send-long.js";
import { RoomSendLink } from "../src/room-send-link.js";
import { importOlderSends } from "../src/room-send-import.js";
import { GitRunError } from "../src/workspace-base-git.js";
import { readRoomSendsAttention } from "../src/room-sends-attention.js";
import { fits, HOST_SENDS, SENDER_BYTES, SENDER_SENDS } from "../src/room-send-index.js";
import type { SendRecipient } from "../src/room-send-recipient.js";
import { readSendIndex, sendIndexPath } from "../src/room-send-store.js";
import {
  AGENT_SENDS_PER_HOUR,
  recordOwnerTurn,
  recordPendingSend,
  roomSendsDirectory,
} from "../src/room-sends.js";
import { readWaited } from "../src/room-waited.js";
import { sendToConversation } from "../src/workspace-agent-send.js";

// Conversations that one agent leads, each from its own session.
vi.mock("../src/workspace-launch-service.js", () => ({
  locateWorkspaceSession: () =>
    Promise.resolve({ path: "/records", repositoryRoot: "/repository", previous: { branch: "b" } }),
}));
vi.mock("../src/workspace-participants.js", () => ({
  resolveParticipants: () => Promise.resolve([]),
  teamAgents: () => Promise.resolve([]),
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

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const at = new Date("2026-12-02T00:00:00.000Z");
const later = (ms: number) => new Date(at.getTime() + ms);
const request = {
  workspaceId: "wsp_mach",
  agentId: "agt_mach",
  sessionId: "s-mach",
  title: "Port the verifier",
  sentBy: "agt_bora",
  source: "wsp_main",
  text: "Review step 1.",
};
const team = [
  { agentId: "agt_bora", displayName: "Bora", roleName: "Product Owner" },
  { agentId: "agt_mach", displayName: "Machining", roleName: "Developer" },
];
const lead = (fields: Partial<SendRecipient> = {}): SendRecipient =>
  ({
    status: "ready",
    agentId: "agt_mach",
    sessions: ["s-mach"],
    worktree: null,
    team,
    ...fields,
  }) as SendRecipient;
const ended = { agentId: "agt_bora", workspaceId: "wsp_main" };

let root: string;
let environment: NodeJS.ProcessEnv;
let directory: string;
let nowMs: number;
let recipients: Map<string, SendRecipient>;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lervo-room-sends-kept-"));
  environment = { LERVO_USER_STATE_DIRECTORY: root };
  directory = roomSendsDirectory(environment);
  // Never the host's own store.
  expect(directory.startsWith(root)).toBe(true);
  nowMs = at.getTime();
  recipients = new Map();
});
afterEach(() => rm(root, { recursive: true, force: true }));

let ids = 0;
const idle: RoomTurns = { busy: () => false, running: () => false };
const newDesk = () =>
  new SendDesk(
    directory,
    (workspaceId) => Promise.resolve(recipients.get(workspaceId) ?? lead()),
    () => nowMs,
    () => `id-${(ids += 1)}`,
  );
/** A core whose answers carry whatever may be carried. */
const desk = (turns: RoomTurns = idle) => {
  const core = newDesk();
  const seen = new Map<string, string>();
  return {
    take: async (turn: typeof ended | null) => {
      const taken = await core.take(turn, turns);
      for (const offer of taken.offers) seen.set(offer.deliveryId, offer.text);
      if (taken.offers.length > 0)
        await core.carried(taken.offers.map((offer) => offer.deliveryId));
      return taken;
    },
    written: (deliveryId: string) => core.written(deliveryId),
    received: (deliveryId: string) =>
      core.repeated(null, [deliveryDigest(seen.get(deliveryId) ?? "")]),
    told: (sendIds: readonly string[]) => core.told(sendIds),
    ownerSpoke: (workspaceId: string) => core.ownerSpoke(workspaceId),
  };
};
const attention = async () =>
  (await readRoomSendsAttention(directory, new Date(nowMs))).map((item) =>
    item.kind === "room_sends_held" ? item.reason : item.kind,
  );
const texts = (offers: readonly SendOffer[]) => offers.map((offer) => offer.text).join("\n");
const record = (text: string, more: Partial<typeof request> = {}) =>
  recordPendingSend(directory, { ...request, ...more, text }, new Date(nowMs));
const storeText = async () => {
  const names = (await readdir(directory)).filter((name) => !name.includes(".lock"));
  return (await Promise.all(names.map((name) => readFile(join(directory, name), "utf8")))).join();
};

describe("recording work for another conversation", () => {
  it("point 1: holds a send past the hourly limit instead of refusing it", async () => {
    for (let index = 0; index < AGENT_SENDS_PER_HOUR; index += 1)
      expect((await record(`Step ${index}`)).held).toBeUndefined();
    expect((await record("Step 24")).held).toMatchObject({
      reason: "hour",
      notBefore: later(HOUR).toISOString(),
    });
    // Another sender's message does not wait for it.
    expect((await record("Mine", { sentBy: "agt_orin" })).held).toBeUndefined();
  });

  it("point 2a: keeps the oldest send when more than 16 wait", async () => {
    for (let index = 0; index < 17; index += 1) await record(`Step ${index}.`);
    expect(await storeText()).toContain("Step 0.");
  });

  it("point 2b: keeps a send older than an hour, also through another write", async () => {
    await record("Review step 1.");
    nowMs += 5 * HOUR;
    await recordOwnerTurn(directory, "wsp_other", new Date(nowMs));
    expect(await storeText()).toContain("Review step 1.");
    expect(texts((await desk().take(null)).offers)).toContain("Review step 1.");
  });

  it("point 3: never writes over an index it cannot read, and finds the messages again", async () => {
    await record("Review step 1.");
    await writeFile(sendIndexPath(directory), "{ not json: the only copy", { mode: 0o600 });
    await record("Review step 2.");
    expect(await storeText()).toContain("the only copy");
    const { offers } = await desk().take(ended);
    expect(texts(offers)).toContain("Review step 1.");
    expect(texts(offers)).toContain("Review step 2.");
  });

  it("point 5: sends at once cannot share the last place under the hourly limit", async () => {
    for (let index = 1; index < AGENT_SENDS_PER_HOUR; index += 1) await record(`Step ${index}`);
    const held = (await Promise.all(Array.from({ length: 4 }, () => record("Last")))).map(
      (send) => send.held?.reason,
    );
    expect(held.filter((reason) => reason === undefined)).toHaveLength(1);
    expect(held.filter((reason) => reason === "hour")).toHaveLength(3);
  });

  it("stops one sender that has run away, and no one else", async () => {
    await record("First");
    const index = JSON.parse(await readFile(sendIndexPath(directory), "utf8")) as {
      entries: { sendId: string }[];
    };
    const [first] = index.entries;
    index.entries = [];
    for (let number = 0; number < SENDER_SENDS; number += 1) {
      const sendId = `snd_${number.toString(16).padStart(24, "0")}`;
      index.entries.push({ ...first, sendId });
      await writeFile(join(directory, `${sendId}.json`), "{}", { mode: 0o600 });
    }
    await writeFile(sendIndexPath(directory), JSON.stringify(index), { mode: 0o600 });
    await expect(record("More")).rejects.toMatchObject({ code: "conversation_send_not_stored" });
    await expect(record("Mine", { sentBy: "agt_orin" })).resolves.toMatchObject({ text: "Mine" });
    expect(HOST_SENDS).toBeGreaterThan(SENDER_SENDS);
  });

  it("takes work an older CLI recorded, and removes it there once it is copied", async () => {
    const older = join(dirname(directory), "room-sends.json");
    await mkdir(dirname(older), { recursive: true });
    const send = { ...request, sendId: `snd_${"a".repeat(24)}`, preparedAt: at.toISOString() };
    const { source: _source, ...old } = send;
    await writeFile(
      older,
      JSON.stringify({
        schemaVersion: 1,
        sends: [old],
        sent: [{ agentId: "agt_bora", at: at.toISOString() }],
      }),
      { mode: 0o600 },
    );
    const { offers } = await desk().take(ended);
    expect(texts(offers)).toContain("Review step 1.");
    expect(JSON.parse(await readFile(older, "utf8"))).toMatchObject({ sends: [], sent: [] });
    // The old place, and the one this delivery took.
    expect((await readSendIndex(directory))?.places).toHaveLength(2);
    expect((await readSendIndex(directory))?.entries).toHaveLength(1);
  });

  it("removes a message a crash left behind after it was received", async () => {
    const send = await record("Review step 1.");
    const path = join(directory, `${send.sendId}.json`);
    const content = await readFile(path, "utf8");
    const first = desk();
    const [offer] = (await first.take(ended)).offers;
    await first.received(offer?.deliveryId ?? "");
    await writeFile(path, content, { mode: 0o600 });
    expect((await desk().take(null)).offers).toEqual([]);
    expect(await readdir(directory)).not.toContain(`${send.sendId}.json`);
  });
});

describe("delivering work to another conversation", () => {
  it("releases what the hourly limit held when its place frees, and says for how long", async () => {
    for (let index = 0; index < AGENT_SENDS_PER_HOUR; index += 1)
      await record(`Step ${index}`, { workspaceId: `wsp_${index}` });
    await record("Held back");
    const core = desk();
    expect(texts((await core.take(ended)).offers)).not.toContain("Held back");
    nowMs += HOUR;
    const { offers } = await core.take(null);
    expect(texts(offers)).toContain("Held back");
    expect(texts(offers)).toContain("Held 60 min.");
  });

  // GitHub issue 734: work that goes out late must never look newly sent.
  describe("shows when work was first sent, not when it goes out", () => {
    const sentAt = "[Lervo room] Sent 2026-12-02 00:00:00Z. If you already read a newer message";

    it("for work the hourly limit held", async () => {
      for (let index = 0; index < AGENT_SENDS_PER_HOUR; index += 1)
        await record(`Step ${index}`, { workspaceId: `wsp_${index}` });
      await record("Held back");
      const core = desk();
      await core.take(ended);
      nowMs += HOUR;
      const [offer] = (await core.take(null)).offers;
      expect(offer?.text).toContain("Held back");
      expect(offer?.text).toContain(sentAt);
      expect(offer?.text).not.toContain("01:00:00Z");
    });

    it("for work that waits for its recipient", async () => {
      await record("Review step 1.");
      recipients.set("wsp_mach", { status: "paused" });
      const core = desk();
      expect((await core.take(ended)).offers).toEqual([]);
      nowMs += 26 * HOUR;
      recipients.delete("wsp_mach");
      expect(texts((await core.take(null)).offers)).toContain(sentAt);
    });

    it("in a batch, for each message and with its date", async () => {
      await record("Review step 1.");
      nowMs += MINUTE;
      await record("Stop.");
      recipients.set("wsp_mach", { status: "paused" });
      const core = desk();
      expect((await core.take(ended)).offers).toEqual([]);
      nowMs += 26 * HOUR;
      recipients.delete("wsp_mach");
      const [offer] = (await core.take(null)).offers;
      expect(offer?.text).toContain("the message above was sent at 2026-12-02 00:01:00Z");
      expect(offer?.text).toContain(", sent 2026-12-02 00:00:00Z in");
      expect(readWaited(offer?.text ?? "")).toEqual([
        { from: "Bora", message: "Stop." },
        { from: "Bora", message: "Review step 1." },
      ]);
    });

    // Held work has a release time, which a batch must not show (pli_5bf3fc18).
    it("in a batch of work the hourly limit held", async () => {
      for (let index = 0; index < AGENT_SENDS_PER_HOUR; index += 1)
        await record(`Step ${index}`, { workspaceId: `wsp_${index}` });
      nowMs += MINUTE;
      await record("First held.");
      nowMs += MINUTE;
      await record("Second held.");
      const core = desk();
      await core.take(ended);
      nowMs += 2 * HOUR;
      const [offer] = (await core.take(null)).offers;
      expect(readWaited(offer?.text ?? "")?.map((item) => item.message)).toEqual([
        "Second held.",
        "First held.",
      ]);
      expect(offer?.text).toContain("Held 1");
      expect(offer?.text).toContain("the message above was sent at 2026-12-02 00:02:00Z");
      expect(offer?.text).toContain(", sent 2026-12-02 00:01:00Z in");
    });

    it("for work that comes back to its sender, whom nothing newer overrules", async () => {
      await record("Review step 1.");
      recipients.set("wsp_mach", { status: "gone" });
      const core = desk();
      const first = await core.take(ended);
      nowMs += HOUR;
      const back = texts([...first.offers, ...(await core.take(null)).offers]);
      expect(back).toContain("This is your own message.");
      expect(back).toContain("[Lervo room] Sent 2026-12-02 00:00:00Z.");
      expect(back).not.toContain("If you already read a newer message");
    });
  });

  it("sends 13 messages in full, oldest batch first, and says that newer work waits", async () => {
    const steps = Array.from({ length: 13 }, (_, number) => `Step ${number}: ${"x".repeat(20)}.`);
    for (const [number, step] of steps.entries()) {
      nowMs = at.getTime() + number * 1_000;
      await record(step);
    }
    const core = desk();
    const [first, ...others] = (await core.take(ended)).offers;
    expect(others).toEqual([]);
    expect(steps.filter((step) => first?.text.includes(step))).toEqual(steps.slice(0, 12));
    expect(first?.text).toContain("1 newer message to you waits and comes next.");
    // Each keeps its own instruction.
    expect(first?.text.split("Bora sent you this work from another conversation.")).toHaveLength(
      13,
    );
    await core.received(first?.deliveryId ?? "");
    const [second] = (await core.take(null)).offers;
    expect(second?.text).toContain(steps[12]);
    expect(second?.text).not.toContain(steps[11]);
  });

  it("carries large messages whole, over as many batches as they need", async () => {
    for (let number = 0; number < 4; number += 1) {
      nowMs += 1_000;
      await record(`${number}${"y".repeat(20_000)}`);
    }
    const core = desk();
    const seen: string[] = [];
    for (let round = 0; round < 4; round += 1)
      for (const offer of (await core.take(round === 0 ? ended : null)).offers) {
        seen.push(offer.text);
        await core.received(offer.deliveryId);
      }
    for (let number = 0; number < 4; number += 1)
      expect(seen.join()).toContain(`${number}${"y".repeat(20_000)}`);
  });

  it("offers a batch again unchanged after a new send, and after a restart", async () => {
    await record("Review step 1.");
    const [first] = (await desk().take(ended)).offers;
    nowMs += MINUTE;
    await record("Then step 2.");
    nowMs += 5 * MINUTE;
    const { offers } = await desk().take(ended);
    expect(offers).toEqual([first]);
    await desk().written(first?.deliveryId ?? "");
    nowMs += HOUR;
    const { offers: next } = await desk().take(null);
    expect(next[0]).toEqual(first);
    expect(next[1]?.text).toContain("Then step 2.");
    expect(next[1]?.text).toContain("was not confirmed");
  });

  it("offers to the lead the conversation has now", async () => {
    await record("Review step 1.");
    const core = desk();
    const [first] = (await core.take(ended)).offers;
    recipients.set("wsp_mach", lead({ agentId: "agt_new", sessions: ["s-new"] } as never));
    nowMs += 6 * MINUTE;
    const [again] = (await core.take(null)).offers;
    expect(again).toEqual({ ...first, agentId: "agt_new", sessions: ["s-new"] });
  });

  it("waits for a paused lead, and gives work back when the conversation is gone", async () => {
    await record("Review step 1.");
    const core = desk();
    recipients.set("wsp_mach", { status: "paused" });
    expect((await core.take(ended)).offers).toEqual([]);
    recipients.set("wsp_mach", { status: "gone" });
    const [back] = (await core.take(null)).offers;
    expect(back).toMatchObject({ workspaceId: "wsp_main" });
    expect(back?.text).toContain("Review step 1.");
    expect(back?.text).toContain("Lervo could not deliver it");
  });

  it("keeps work that nowhere can take", async () => {
    await record("Review step 1.");
    recipients.set("wsp_mach", { status: "gone" });
    recipients.set("wsp_main", { status: "gone" });
    const core = desk();
    expect((await core.take(ended)).offers).toEqual([]);
    await core.take(null);
    const index = await readSendIndex(directory);
    expect(index?.entries).toMatchObject([{ blocked: "undeliverable" }]);
    expect(await storeText()).toContain("Review step 1.");
  });

  describe("a message over 65,536 characters", () => {
    const long = "x".repeat(200_000);

    it("is split where no file can stand, and leaves only after its last part", async () => {
      await record(long);
      const core = desk();
      let carried = "";
      let parts = 0;
      let turn: typeof ended | null = ended;
      for (;;) {
        const [offer] = (await core.take(turn)).offers;
        turn = null;
        if (offer === undefined) break;
        parts += 1;
        expect(offer.text.length).toBeLessThanOrEqual(65_536);
        expect(offer.text).toContain(`Part ${parts} of 4.`);
        carried += /x{100,}/u.exec(offer.text)?.[0] ?? "";
        expect((await readSendIndex(directory))?.entries).toHaveLength(1);
        await core.received(offer.deliveryId);
      }
      expect(parts).toBe(4);
      expect(carried).toBe(long);
      expect((await readSendIndex(directory))?.entries).toEqual([]);
    });

    it("is a file in the recipient's worktree, written again when it is missing", async () => {
      const worktree = join(root, "worktree");
      await mkdir(worktree);
      await promisify(execFile)("git", ["init", "--quiet", worktree]);
      await writeFile(join(worktree, ".gitignore"), ".lervo/state/\n");
      recipients.set("wsp_mach", lead({ worktree } as never));
      const send = await record(long);
      const path = join(worktree, ".lervo/state/room-sends", `${send.sendId}.md`);
      const core = desk();
      const [offer] = (await core.take(ended)).offers;
      expect(offer?.text).toContain(`.lervo/state/room-sends/${send.sendId}.md`);
      expect(offer?.text).not.toContain(worktree);
      expect(await readFile(path, "utf8")).toBe(`${long}\n`);
      await rm(path);
      nowMs += 6 * MINUTE;
      expect((await core.take(null)).offers).toEqual([offer]);
      expect(await readFile(path, "utf8")).toBe(`${long}\n`);
      // It stays after the receipt, long enough to be read.
      await core.received(offer?.deliveryId ?? "");
      nowMs += 6 * 24 * HOUR;
      await core.take(null);
      expect(await readFile(path, "utf8")).toBe(`${long}\n`);
      nowMs += 2 * 24 * HOUR;
      await core.take(null);
      await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("is split where Git does not ignore the file, also after it was offered as one", async () => {
      const worktree = join(root, "worktree");
      await mkdir(worktree);
      await promisify(execFile)("git", ["init", "--quiet", worktree]);
      await writeFile(join(worktree, ".gitignore"), ".lervo/state/\n");
      recipients.set("wsp_mach", lead({ worktree } as never));
      await record(long);
      const core = desk();
      expect(texts((await core.take(ended)).offers)).toContain("Read the whole file");
      await rm(join(worktree, ".gitignore"));
      nowMs += 6 * MINUTE;
      expect(texts((await core.take(null)).offers)).toContain("Part 1 of 4.");
    });
  });
});

describe("what the hourly limit counts", () => {
  it("takes a place for each delivery, so held work never goes out as more turns than that", async () => {
    for (let index = 0; index < AGENT_SENDS_PER_HOUR; index += 1)
      await record(`Step ${index}`, { workspaceId: `wsp_${index}` });
    for (let index = 0; index < 30; index += 1) await record(`h${index}${"z".repeat(33_000)}`);
    const core = desk();
    const turnsIn = async (turn: typeof ended | null) => {
      let turns = 0;
      for (;;) {
        const { offers } = await core.take(turns === 0 ? turn : null);
        if (offers.length === 0) return turns;
        for (const offer of offers) await core.received(offer.deliveryId);
        turns += offers.length;
        nowMs += 1_000;
      }
    };
    expect(await turnsIn(ended)).toBe(24);
    nowMs += HOUR;
    expect(await turnsIn(null)).toBe(24);
    // The rest waits for a place, which is no delay to report.
    expect(await attention()).not.toContain("overdue");
    nowMs += HOUR;
    expect(await turnsIn(null)).toBe(6);
  });

  it("counts work a loop's end lets go", async () => {
    const own = (from: string, to: string) =>
      recordPendingSend(
        directory,
        {
          ...request,
          workspaceId: `wsp_${to}`,
          source: `wsp_${from}`,
          from: { workspaceId: `wsp_${from}`, title: from, relation: "own" },
        },
        new Date(nowMs),
      );
    for (let index = 0; index < 4; index += 1) {
      await own("a", "b");
      await own("b", "a");
    }
    const core = desk();
    let turns = 0;
    const go = async (turn: typeof ended | null) => {
      const { offers } = await core.take(turn);
      turns += offers.length;
      for (const offer of offers) await core.received(offer.deliveryId);
    };
    await go({ ...ended, workspaceId: "wsp_a" });
    await go({ ...ended, workspaceId: "wsp_b" });
    expect((await own("a", "b")).held?.reason).toBe("loop");
    for (let index = 0; index < AGENT_SENDS_PER_HOUR - 2; index += 1)
      await record(`Step ${index}`, { workspaceId: `wsp_o${index}` });
    await go(ended);
    expect(turns).toBe(AGENT_SENDS_PER_HOUR);
    // The owner ends the loop, and its message still waits for a place.
    await core.ownerSpoke("wsp_b");
    await go(null);
    expect(turns).toBe(AGENT_SENDS_PER_HOUR);
    expect((await readSendIndex(directory))?.entries).toMatchObject([
      { state: "ready", blocked: "place" },
    ]);
    nowMs += HOUR;
    await go(null);
    expect(turns).toBe(AGENT_SENDS_PER_HOUR + 1);
  });

  it("gives the place back when no answer carried the delivery", async () => {
    await record("START the migration");
    const core = newDesk();
    await core.take(ended, idle);
    expect((await readSendIndex(directory))?.places).toHaveLength(1);
    await core.take(null, { ...idle, busy: () => true });
    expect((await readSendIndex(directory))?.places).toEqual([]);
  });

  it("counts saved deliveries toward what a sender may keep", async () => {
    await record("x".repeat(20_000));
    await desk().take(ended);
    const index = await readSendIndex(directory);
    const bytes = index?.entries[0]?.bytes ?? 0;
    const batch = index?.batches[0]?.bytes ?? 0;
    expect(batch).toBeGreaterThan(20_000);
    expect(fits(index as never, "agt_bora", SENDER_BYTES - bytes - batch)).toBe(true);
    expect(fits(index as never, "agt_bora", SENDER_BYTES - bytes - batch + 1)).toBe(false);
  });
});

describe("what counts as offered", () => {
  it("is overdue, and not unconfirmed, while no answer carried it", async () => {
    await record("Night work");
    const core = newDesk();
    await core.take(ended, idle);
    nowMs += 10 * MINUTE;
    expect(await attention()).toEqual(["overdue"]);
    nowMs += 8 * HOUR;
    await core.take(null, idle);
    expect(await attention()).toEqual(["overdue"]);
    expect((await readSendIndex(directory))?.batches).toMatchObject([{ offers: 0 }]);
  });

  it("is unconfirmed an hour after the session host asked for it", async () => {
    await record("Review step 1.");
    const core = desk();
    const [offer] = (await core.take(ended)).offers;
    nowMs += 30 * MINUTE;
    await core.written(offer?.deliveryId ?? "");
    nowMs += 59 * MINUTE;
    expect(await attention()).toEqual([]);
    nowMs += 2 * MINUTE;
    expect(await attention()).toEqual(["unconfirmed"]);
  });

  it("waits for a busy recipient, and then brings the start and the stop together", async () => {
    await record("START the migration");
    const busy = { current: true };
    const core = desk({ ...idle, busy: () => busy.current });
    expect((await core.take(ended)).offers).toEqual([]);
    nowMs += 5 * MINUTE;
    await record("STOP, do not migrate");
    expect((await core.take(ended)).offers).toEqual([]);
    nowMs += 2 * HOUR;
    expect((await core.take(null)).offers).toEqual([]);
    expect(await attention()).toEqual([]);
    busy.current = false;
    const { offers } = await core.take(null);
    expect(offers).toHaveLength(1);
    expect(offers[0]?.text.indexOf("STOP, do not migrate")).toBeLessThan(
      offers[0]?.text.indexOf("START the migration") ?? 0,
    );
    expect(offers[0]?.text).not.toContain("not confirmed");
  });

  it("takes newer work into a delivery no answer carried", async () => {
    await record("START the migration");
    const core = newDesk();
    await core.take(ended, idle);
    nowMs += MINUTE;
    await record("STOP, do not migrate");
    const { offers } = await core.take(ended, idle);
    expect(offers).toHaveLength(1);
    expect(offers[0]?.text).toContain("STOP, do not migrate");
    expect((await readSendIndex(directory))?.batches).toHaveLength(1);
  });

  it("keeps one copy in memory, beside what other agents wait for", async () => {
    await record("Night work");
    const tasks: Promise<void>[] = [];
    const settle = async () => {
      while (tasks.length > 0) await Promise.all(tasks.splice(0));
    };
    const carried: string[] = [];
    const core = newDesk();
    const link = new RoomSendLink(
      {
        take: (turn, turns) => core.take(turn, turns),
        carried: (deliveryIds) => {
          carried.push(...deliveryIds);
          return core.carried(deliveryIds);
        },
        written: (deliveryId) => core.written(deliveryId),
        repeated: (workspaceId, digests) => core.repeated(workspaceId, digests),
        told: (sendIds) => core.told(sendIds),
        ownerSpoke: (workspaceId) => core.ownerSpoke(workspaceId),
      },
      {
        deliveries: (offers) => offers.map((offer) => ({ ...offer, sessionId: null })),
        lines: () => [],
        conversationOf: () => "wsp_main",
        busy: () => false,
        running: () => false,
      },
      (task) => void tasks.push(task),
    );
    vi.useFakeTimers({ toFake: ["Date"], now: at });
    try {
      await link.turnEnded("s-bora", "agt_bora");
      for (let look = 0; look < 20; look += 1) {
        nowMs += 10 * MINUTE;
        vi.setSystemTime(nowMs);
        link.due();
        await settle();
      }
      expect(carried).toEqual([]);
      // What a look found too long ago is looked for again before an answer carries it.
      vi.setSystemTime(nowMs + 2 * MINUTE);
      expect(link.carry(16)).toEqual([]);
      link.output([]);
      await settle();
      expect(link.carry(16)).toHaveLength(1);
      expect(link.carry(16)).toEqual([]);
      await settle();
      expect(carried).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a read that fails for a moment", () => {
  it("changes nothing, and the next look goes on as before", async () => {
    await record("Review step 1.");
    const core = desk();
    const [offer] = (await core.take(ended)).offers;
    await chmod(sendIndexPath(directory), 0o000);
    await expect(core.take(null)).rejects.toMatchObject({ code: "EACCES" });
    await expect(record("Review step 2.")).rejects.toMatchObject({
      code: "conversation_send_not_stored",
    });
    await chmod(sendIndexPath(directory), 0o600);
    nowMs += 6 * MINUTE;
    expect((await core.take(null)).offers).toEqual([offer]);
    expect((await readdir(directory)).filter((name) => name.includes("unreadable"))).toEqual([]);
  });

  it("keeps a message whose file cannot be read now, and no newer work passes it", async () => {
    const send = await record("Review step 1.");
    nowMs += 1_000;
    await record("Then step 2.");
    const path = join(directory, `${send.sendId}.json`);
    await chmod(path, 0o000);
    const core = desk();
    expect((await core.take(ended)).offers).toEqual([]);
    await chmod(path, 0o600);
    const { offers } = await core.take(null);
    expect(texts(offers)).toContain("Review step 1.");
    expect(texts(offers)).toContain("Then step 2.");
  });

  it("sets aside a message whose content is wrong, and sends the others", async () => {
    const send = await record("Review step 1.");
    await record("Then step 2.");
    await writeFile(join(directory, `${send.sendId}.json`), "{ wrong", { mode: 0o600 });
    const { offers } = await desk().take(ended);
    expect(texts(offers)).toContain("Then step 2.");
    expect(await attention()).toContain("room_sends_unreadable");
  });
});

describe("the check for a long message's file", () => {
  const long = "x".repeat(200_000);
  const worktreeWith = async (ignore: string) => {
    const worktree = join(root, "worktree");
    await mkdir(worktree);
    await promisify(execFile)("git", ["init", "--quiet", worktree]);
    await writeFile(join(worktree, ".gitignore"), ignore);
    return worktree;
  };

  it("never splits a message for a check that failed", async () => {
    const worktree = await worktreeWith(".lervo/state/\n");
    const send = { ...request, sendId: `snd_${"a".repeat(24)}`, preparedAt: at.toISOString() };
    const failing = () => Promise.reject(new GitRunError(null, "timed out"));
    expect(await placeLongSend(worktree, send, failing)).toBe("unsure");
    expect(await placeLongSend(join(root, "nowhere"), send)).toBe("unsure");
    expect(await placeLongSend(worktree, send)).toBe("placed");
    await rm(join(worktree, ".gitignore"));
    expect(await placeLongSend(worktree, send)).toBe("unfit");
  });

  it("offers nothing while it fails, and the same delivery afterwards", async () => {
    const worktree = await worktreeWith(".lervo/state/\n");
    recipients.set("wsp_mach", lead({ worktree } as never));
    await record(long);
    const core = desk();
    const [offer] = (await core.take(ended)).offers;
    for (const broken of [null, join(root, "nowhere")]) {
      recipients.set("wsp_mach", lead({ worktree: broken } as never));
      nowMs += 6 * MINUTE;
      expect((await core.take(null)).offers).toEqual([]);
    }
    recipients.set("wsp_mach", lead({ worktree } as never));
    nowMs += 10 * MINUTE;
    expect((await core.take(null)).offers).toEqual([offer]);
    await core.received(offer?.deliveryId ?? "");
    expect((await readSendIndex(directory))?.entries).toEqual([]);
  });
});

describe("the line in the sender's conversation", () => {
  it("shows at the end of a turn longer than an hour, when the work goes out", async () => {
    await record("Early in a long turn");
    const running = { current: true };
    const core = desk({ ...idle, running: () => running.current });
    nowMs += 2 * HOUR;
    expect((await core.take(null)).offers).toEqual([]);
    running.current = false;
    const end = await core.take(ended);
    expect(end.offers).toHaveLength(1);
    expect(end.lines).toMatchObject([{ code: "work_sent" }]);
  });

  it("shows at the sender's next turn end when the work went out without one", async () => {
    await record("Review step 1.");
    const core = desk();
    nowMs += HOUR;
    expect((await core.take(null)).offers).toHaveLength(1);
    const { lines } = await core.take(ended);
    expect(lines).toMatchObject([{ code: "work_sent" }]);
    await core.told(lines.map((line) => line.sendId));
    expect((await core.take(ended)).lines).toEqual([]);
  });

  it("comes with the next answer when the look took too long, once", async () => {
    await record("Review step 1.");
    const core = newDesk();
    const tasks: Promise<void>[] = [];
    let wait = 2_300;
    const link = new RoomSendLink(
      {
        take: async (turn, turns) => {
          await new Promise((done) => setTimeout(done, wait));
          return core.take(turn, turns);
        },
        carried: (deliveryIds) => core.carried(deliveryIds),
        written: (deliveryId) => core.written(deliveryId),
        repeated: (workspaceId, digests) => core.repeated(workspaceId, digests),
        told: (sendIds) => core.told(sendIds),
        ownerSpoke: (workspaceId) => core.ownerSpoke(workspaceId),
      },
      {
        deliveries: (offers) => offers.map((offer) => ({ ...offer, sessionId: null })),
        lines: (_sessionId, lines) =>
          lines.map(() => ({ kind: "status", event: "turn_started" }) as HostedDecodedEvent),
        conversationOf: () => "wsp_main",
        busy: () => false,
        running: () => false,
      },
      (task) => void tasks.push(task),
    );
    const ending = link.turnEnded("s-bora", "agt_bora");
    expect((await ending).events).toEqual([]);
    expect(link.late("s-bora")).toEqual([]);
    while (tasks.length > 0) await Promise.all(tasks.splice(0));
    // Nothing is recorded as shown before an answer shows it.
    expect((await readSendIndex(directory))?.entries[0]?.told).toBeUndefined();
    expect(link.late("s-bora")).toHaveLength(1);
    expect(link.late("s-bora")).toEqual([]);
    while (tasks.length > 0) await Promise.all(tasks.splice(0));
    expect((await readSendIndex(directory))?.entries[0]?.told).toBe(true);
    wait = 0;
    expect((await link.turnEnded("s-bora", "agt_bora")).events).toEqual([]);
  });
});

describe("one delivery never holds up what else waits", () => {
  it("lets the next delivery go an hour after the first offer, also when it was never asked for", async () => {
    await record("First");
    const core = desk();
    await core.take(ended);
    nowMs += MINUTE;
    await record("Second");
    nowMs += 58 * MINUTE;
    expect(texts((await core.take(ended)).offers)).not.toContain("Second");
    nowMs += 2 * MINUTE;
    const { offers } = await core.take(null);
    expect(texts(offers)).toContain("Second");
    expect(texts(offers)).toContain("was not confirmed");
  });

  it("removes one carried batch for one repeat of the same text", async () => {
    const core = newDesk();
    const deliveries: SendOffer[] = [];
    for (let round = 0; round < 3; round += 1) {
      // Sent in the same second, so the texts are the same.
      await recordPendingSend(directory, { ...request, text: "Continue." }, at);
      const { offers } = await core.take(ended, idle);
      const offer = offers.find(
        (candidate) => !deliveries.some((known) => known.deliveryId === candidate.deliveryId),
      ) as SendOffer;
      deliveries.push(offer);
      // No answer carries the third.
      if (round === 2) break;
      await core.carried([offer.deliveryId]);
      await core.written(offer.deliveryId);
      nowMs += HOUR + MINUTE;
    }
    const [first, second, third] = deliveries;
    expect(second?.text).toBe(third?.text);
    const left = async () =>
      (await readSendIndex(directory))?.batches.map((batch) => batch.deliveryId);
    await core.repeated("wsp_mach", [deliveryDigest(second?.text ?? "")]);
    expect(await left()).toEqual([first?.deliveryId, third?.deliveryId]);
    await core.repeated("wsp_mach", [deliveryDigest(third?.text ?? "")]);
    expect(await left()).toEqual([first?.deliveryId, third?.deliveryId]);
    await core.carried([third?.deliveryId ?? ""]);
    await core.repeated("wsp_mach", [deliveryDigest(third?.text ?? "")]);
    expect(await left()).toEqual([first?.deliveryId]);
  });

  it("removes the older of two carried batches for one repeat, and both for two", async () => {
    const core = desk();
    for (let round = 0; round < 3; round += 1) {
      // Sent in the same second, so the texts are the same.
      await recordPendingSend(directory, { ...request, text: "Continue." }, at);
      await core.take(ended);
      nowMs += HOUR + MINUTE;
    }
    const [first, second, third] = (await readSendIndex(directory))?.batches ?? [];
    expect(second?.digest).toBe(third?.digest);
    const left = async () =>
      (await readSendIndex(directory))?.batches.map((batch) => batch.deliveryId);
    const again = newDesk();
    await again.repeated("wsp_mach", [third?.digest ?? ""]);
    expect(await left()).toEqual([first?.deliveryId, third?.deliveryId]);
    await again.repeated("wsp_mach", [first?.digest ?? "", third?.digest ?? ""]);
    expect(await left()).toEqual([]);
  });

  it("takes a repeat of an unknown conversation only when it can be one batch", async () => {
    await record("Continue.");
    await record("Continue.", { workspaceId: "wsp_other" });
    const core = desk();
    const { offers } = await core.take(ended);
    expect(new Set(offers.map((offer) => offer.text)).size).toBe(1);
    await core.received(offers[0]?.deliveryId ?? "");
    expect((await readSendIndex(directory))?.batches).toHaveLength(2);
  });

  it("offers another sender's message while a split one lacks places", async () => {
    for (let index = 0; index < 21; index += 1)
      await record(`Step ${index}`, { workspaceId: `wsp_${index}` });
    const core = desk();
    await core.take(ended);
    nowMs += MINUTE;
    await record("x".repeat(250_000));
    nowMs += MINUTE;
    await record("Later work of the same sender");
    expect((await core.take(ended)).offers).toEqual([]);
    nowMs += MINUTE;
    await record("Urgent", { sentBy: "agt_orin", source: "wsp_orin" });
    const { offers } = await core.take({ agentId: "agt_orin", workspaceId: "wsp_orin" });
    expect(offers).toHaveLength(1);
    expect(offers[0]?.text).toContain("Urgent");
    expect(texts(offers)).not.toContain("Later work");
    expect(
      (await readSendIndex(directory))?.entries.filter((entry) => entry.blocked === "place"),
    ).toHaveLength(2);
  });

  it("offers other senders' messages while the check fails, and splits after an hour of that", async () => {
    const worktree = join(root, "no-repository");
    await mkdir(worktree);
    recipients.set("wsp_mach", lead({ worktree } as never));
    await record("x".repeat(200_000));
    const core = desk();
    expect((await core.take(ended)).offers).toEqual([]);
    nowMs += MINUTE;
    await record("Short", { sentBy: "agt_orin", source: "wsp_orin" });
    const { offers } = await core.take({ agentId: "agt_orin", workspaceId: "wsp_orin" });
    expect(texts(offers)).toContain("Short");
    await core.received(offers[0]?.deliveryId ?? "");
    nowMs += 58 * MINUTE;
    expect((await core.take(null)).offers).toEqual([]);
    nowMs += MINUTE;
    expect(texts((await core.take(null)).offers)).toContain("Part 1 of 4.");
  });

  it("offers other senders' messages while one message cannot be read", async () => {
    const send = await record("Cannot be read now");
    await record("Newer work of the same sender");
    await record("Short", { sentBy: "agt_orin", source: "wsp_main" });
    const path = join(directory, `${send.sendId}.json`);
    await chmod(path, 0o000);
    const core = desk();
    await core.take(ended);
    const { offers } = await core.take({ ...ended, agentId: "agt_orin" });
    expect(texts(offers)).toContain("Short");
    expect(texts(offers)).not.toContain("Newer work");
    await chmod(path, 0o600);
  });

  it("counts an hour without a worktree from when it went missing", async () => {
    const worktree = join(root, "worktree");
    await mkdir(worktree);
    await promisify(execFile)("git", ["init", "--quiet", worktree]);
    await writeFile(join(worktree, ".gitignore"), ".lervo/state/\n");
    const there = lead({ worktree } as never);
    recipients.set("wsp_mach", there);
    await record("x".repeat(200_000));
    const core = desk();
    const [offer] = (await core.take(ended)).offers;
    const missing = async () => {
      recipients.set("wsp_mach", lead());
      const { offers } = await core.take(null);
      return texts(offers);
    };
    nowMs += 61 * MINUTE;
    expect(await missing()).toBe("");
    nowMs += 59 * MINUTE;
    expect(await missing()).toBe("");
    // Found again, the time starts over.
    recipients.set("wsp_mach", there);
    expect((await core.take(null)).offers).toEqual([offer]);
    nowMs += 2 * MINUTE;
    expect(await missing()).toBe("");
    nowMs += 61 * MINUTE;
    expect(await missing()).toContain("Part 1 of 4.");
  });

  it("carries nothing to a recipient whose turn began since the look", async () => {
    await record("START the migration");
    const core = newDesk();
    const tasks: Promise<void>[] = [];
    let busy = false;
    const link = new RoomSendLink(
      core,
      {
        deliveries: (offers) => offers.map((offer) => ({ ...offer, sessionId: null })),
        lines: () => [],
        conversationOf: () => "wsp_main",
        busy: () => busy,
        running: () => false,
      },
      (task) => void tasks.push(task),
    );
    await link.turnEnded("s-bora", "agt_bora");
    busy = true;
    expect(link.carry(16)).toEqual([]);
    nowMs += MINUTE;
    await record("STOP, do not migrate");
    busy = false;
    await link.turnEnded("s-bora", "agt_bora");
    const [delivery] = link.carry(16);
    expect(delivery?.text).toContain("START the migration");
    expect(delivery?.text).toContain("STOP, do not migrate");
    await Promise.all(tasks);
  });

  it("keeps a batch the session host asked for, though no answer was noted as carrying it", async () => {
    await record("First");
    const core = newDesk();
    const [offer] = (await core.take(ended, idle)).offers;
    await core.written(offer?.deliveryId ?? "");
    nowMs += MINUTE;
    await record("Second");
    await core.take(ended, idle);
    expect((await readSendIndex(directory))?.batches.map((batch) => batch.deliveryId)).toEqual([
      offer?.deliveryId,
    ]);
  });
});

describe("work an older CLI goes on recording", () => {
  it("reports a send as recorded when only the older file cannot be rewritten", async () => {
    const older = join(dirname(directory), "room-sends.json");
    const place = { agentId: "agt_bora", at: at.toISOString() };
    await mkdir(directory, { recursive: true });
    await writeFile(older, JSON.stringify({ schemaVersion: 1, sends: [], sent: [place] }));
    // The store's own directory stays writable, and the one above it does not.
    await record("First");
    await writeFile(older, JSON.stringify({ schemaVersion: 1, sends: [], sent: [place] }));
    await chmod(root, 0o500);
    try {
      await expect(record("Second")).resolves.toMatchObject({ text: "Second" });
      await expect(record("Third")).resolves.toMatchObject({ text: "Third" });
    } finally {
      await chmod(root, 0o700);
    }
    const index = await readSendIndex(directory);
    expect(index?.entries).toHaveLength(3);
    // Meeting the old place again counts it once.
    expect(index?.places).toHaveLength(1);
  });

  it("keeps what it added meanwhile, and copies a malformed file aside once", async () => {
    const older = join(dirname(directory), "room-sends.json");
    await mkdir(dirname(older), { recursive: true });
    await writeFile(
      older,
      JSON.stringify({ schemaVersion: 1, sends: [{ sendId: "broken" }], sent: [] }),
      { mode: 0o600 },
    );
    const core = desk();
    await core.take(null);
    const imports = importOlderSends(directory);
    const place = { agentId: "agt_bora", at: at.toISOString() };
    const old = { ...request, sendId: `snd_${"b".repeat(24)}`, preparedAt: at.toISOString() };
    await writeFile(older, JSON.stringify({ schemaVersion: 1, sends: [old], sent: [] }));
    const taken = await imports.take(nowMs, new Set());
    await writeFile(older, JSON.stringify({ schemaVersion: 1, sends: [old], sent: [place] }));
    await taken?.done();
    expect(JSON.parse(await readFile(older, "utf8"))).toMatchObject({ sends: [], sent: [place] });
    for (let look = 0; look < 3; look += 1) await core.take(null);
    const aside = (await readdir(dirname(older))).filter((name) => name.includes("unreadable"));
    expect(aside).toHaveLength(1);
  });
});

describe("a delivery the provider may not have", () => {
  const item: HostedDecodedEvent = {
    kind: "item",
    content: { kind: "tool_activity", name: "Bash", status: "succeeded", calls: 1 },
    createdAtMs: 1,
  };
  const finished: HostedDecodedEvent = { kind: "status", event: "turn_finished" };

  /** A room whose sender just ended a turn that sent one message, and what it offered. */
  async function offeredThroughLink() {
    await record("Review step 1.");
    const tasks: Promise<void>[] = [];
    const idle = async () => {
      while (tasks.length > 0) await Promise.all(tasks.splice(0));
    };
    const link = new RoomLink(
      (sessionId) =>
        Promise.resolve({
          workspaceId: sessionId === "s-bora" ? "wsp_main" : "wsp_mach",
          projectId: "prj_1",
          agentId: sessionId === "s-bora" ? "agt_bora" : "agt_mach",
          team,
          sessions: new Map([["agt_bora", "s-bora"]]),
        }),
      (task) => void tasks.push(task),
      () => Promise.resolve([]),
      undefined,
      undefined,
      undefined,
      newDesk(),
    );
    link.opened("d1", "s-bora", true);
    link.opened("d2", "s-mach", true);
    await idle();
    const answer = link.output("d1", "s-bora", [finished]);
    const output = (await answer.settled) ?? answer;
    const [delivery] = output.deliveries ?? [];
    expect(delivery?.sessionId).toBe("s-mach");
    expect(output.events).toContainEqual(
      expect.objectContaining({ content: expect.objectContaining({ code: "work_sent" }) }),
    );
    const text = delivery?.text ?? "";
    link.sent("d2", "s-mach", delivery?.deliveryId, [
      { kind: "item", content: { kind: "user_message", text }, createdAtMs: 1 },
    ]);
    await idle();
    const left = async () => (await readSendIndex(directory))?.entries.length;
    return { link, idle, left, text };
  }

  it("point 4: leaves the store only when the provider repeats it", async () => {
    const { link, idle, left, text } = await offeredThroughLink();
    // The session host asked for the bytes. Nothing shows that they were written.
    expect(await left()).toBe(1);
    link.received("s-mach", [text]);
    await idle();
    expect(await left()).toBe(0);
    expect(await storeText()).not.toContain("Review step 1.");
  });

  it("stays through output left over from earlier work", async () => {
    const { link, idle, left } = await offeredThroughLink();
    link.output("d2", "s-mach", [item, finished]);
    link.received("s-mach", []);
    await idle();
    expect(await left()).toBe(1);
  });

  it("stays when the provider repeats another message", async () => {
    const { link, idle, left } = await offeredThroughLink();
    link.received("s-mach", ["Review step 2."]);
    await idle();
    expect(await left()).toBe(1);
  });

  it("stays when the write fails after decoder.send", async () => {
    const { link, idle, left } = await offeredThroughLink();
    link.closed("d2", "s-mach");
    await idle();
    expect(await left()).toBe(1);
  });

  it("leaves the store when a core that started since sees the repeat", async () => {
    const { idle, left, text } = await offeredThroughLink();
    const tasks: Promise<void>[] = [];
    const later = new RoomLink(
      () =>
        Promise.resolve({
          workspaceId: "wsp_mach",
          projectId: "prj_1",
          agentId: "agt_mach",
          team,
          sessions: new Map(),
        }),
      (task) => void tasks.push(task),
      () => Promise.resolve([]),
      undefined,
      undefined,
      undefined,
      newDesk(),
    );
    // The same words in another conversation prove nothing here.
    await newDesk().repeated("wsp_other", [deliveryDigest(text)]);
    await idle();
    expect(await left()).toBe(1);
    later.received("s-mach", [text]);
    while (tasks.length > 0) await Promise.all(tasks.splice(0));
    expect(await left()).toBe(0);
  });
});

describe("work between one agent's own conversations", () => {
  const go = async (from: string, to: string) => {
    const result = await sendToConversation(
      { workspaceId: `wsp_${to}`, from: "agt_mach", text: "Go on." },
      { ...environment, LERVO_AGENT_ID: "agt_mach", LERVO_CONVERSATION_ID: `wsp_${from}` },
      new Date(nowMs),
    );
    return result.status;
  };
  const around = async (cycle: readonly string[], count: number) => {
    const sent = [];
    for (let index = 0; index < count; index += 1) {
      nowMs += MINUTE / 4;
      sent.push(
        await go(
          cycle[index % cycle.length] as string,
          cycle[(index + 1) % cycle.length] as string,
        ),
      );
    }
    return sent;
  };

  it("point 1: queues a fourth send in a row", async () => {
    expect(await around(["a", "b"], 4)).toEqual(Array(4).fill("queued"));
  });

  it("never holds a parent that works with four children", async () => {
    const sent = [];
    for (const child of ["b", "c", "d", "e"]) sent.push(await go("a", child), await go(child, "a"));
    expect(sent).toEqual(Array(8).fill("queued"));
  });

  it("queues corrections the other conversation has not answered", async () => {
    const sent = [];
    for (let index = 0; index < 10; index += 1) sent.push(await go("a", "b"));
    expect(sent).toEqual(Array(10).fill("queued"));
  });

  it.each([
    { cycle: ["a", "b"], goOut: 8 },
    { cycle: ["a", "b", "c"], goOut: 12 },
  ])("holds a cycle of $cycle.length after $goOut sends", async ({ cycle, goOut }) => {
    expect(await around(cycle, goOut + 1)).toEqual([...Array(goOut).fill("queued"), "held"]);
  });

  it("lets a held loop go after an hour, and holds its next repeat again", async () => {
    await around(["a", "b"], 9);
    expect(await go("a", "b")).toBe("held");
    nowMs += HOUR;
    const core = desk();
    const { offers } = await core.take(null);
    expect(texts(offers)).toContain("Lervo held this as a loop (hold 1).");
    // The answer goes out, since nothing was sent that way for an hour; the next repeat is held.
    expect(await go("b", "a")).toBe("queued");
    expect(await go("a", "b")).toBe("held");
    const index = await readSendIndex(directory);
    expect(index?.directions.find((direction) => direction.from === "wsp_a")?.holds).toBe(2);
  });

  it("lets a held loop go when the owner, or another agent, speaks there", async () => {
    await around(["a", "b"], 9);
    const core = desk();
    const held = async () =>
      (await readSendIndex(directory))?.entries.filter((entry) => entry.state === "held").length;
    expect(await held()).toBe(1);
    await recordOwnerTurn(directory, "wsp_elsewhere", new Date(nowMs));
    expect(await held()).toBe(1);
    await core.ownerSpoke("wsp_b");
    expect(await held()).toBe(0);
    await around(["a", "b"], 9);
    expect(await held()).toBe(1);
    await record("New step.", { workspaceId: "wsp_b", sentBy: "agt_bora" });
    expect(await held()).toBe(0);
  });

  it("starts a direction over after an hour without a send that way", async () => {
    await around(["a", "b"], 8);
    nowMs += HOUR + MINUTE;
    expect(await go("a", "b")).toBe("queued");
  });
});
