import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { copyOldRoom, readOldRoomCopies } from "../src/old-room-copies.js";
import { EMPTY_OLD_ROOM, OldRoomUnreadableError, readOldRoom } from "../src/old-room.js";
import type { OldHeldMessage } from "../src/old-room-state.js";
import type { ReadHeldMessage } from "../src/room-held-text.js";
import { moveOldRecordsAtStart } from "../src/work-move-resident.js";
import {
  keepOldRoomMessages,
  oldRoomMessagesFor,
  oldRoomMessagesPath,
  oldRoomMessagesShown,
} from "../src/old-room-messages.js";
import { promptOldMessages, promptOldMessagesShown } from "../src/terminal-old-messages.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function directory(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-old-room-"));
  roots.push(root);
  return root;
}

const reader = { workspaceId: "wsp_a", agentId: "agt_reader" };
const held = (id: string, sentAtMs: number, more: Partial<OldHeldMessage["heldFor"]> = {}) =>
  ({
    deliveryId: id,
    depth: 1,
    from: "Orin",
    atMs: sentAtMs + 5,
    sentAtMs,
    heldFor: {
      sessionId: "session-reader",
      holder: "1:a",
      reason: "loop",
      digest: `digest-${id}`,
      fromRole: "Adversarial Reviewer",
      fromSessionId: "session-orin",
      ...reader,
      ...more,
    },
  }) as OldHeldMessage;
const said = async (_session: string, digest: string) => `words of ${digest}`;
const keep = (path: string, messages: OldHeldMessage[], read: ReadHeldMessage = said) =>
  keepOldRoomMessages(path, { held: messages, counted: [] }, read);

describe("what the old room rules left (ADR-0700)", () => {
  it("reads owed answers of any age, and names what is malformed", async () => {
    const path = resolve(await directory(), "room-routing.json");
    const owed = { workspaceId: "wsp_a", agentId: "agt_1", waiting: "agt_2", atMs: 1 };
    await writeFile(
      path,
      JSON.stringify({
        owed: [{ ...owed, told: true }, { workspaceId: "wsp_b", agentId: 7 }, "x"],
        deliveries: [
          held("one", 10),
          { deliveryId: "sent", depth: 0, from: "Juno", atMs: 3 },
          { deliveryId: "broken", heldFor: { workspaceId: "wsp_c" } },
        ],
        counted: [{ workspaceId: "wsp_d" }],
      }),
    );
    const room = await readOldRoom(path);
    expect(room.owed).toEqual([owed]);
    expect(room.held.map(({ deliveryId }) => deliveryId)).toEqual(["one"]);
    expect(room.malformed.map(({ workspaceId }) => workspaceId)).toEqual([
      "wsp_b",
      null,
      "wsp_c",
      "wsp_d",
    ]);
  });

  it("never reads a damaged file as one that owes nothing", async () => {
    const path = resolve(await directory(), "room-routing.json");
    expect(await readOldRoom(path)).toEqual({ owed: [], malformed: [], held: [], counted: [] });
    await writeFile(path, "{");
    await expect(readOldRoom(path)).rejects.toBeInstanceOf(OldRoomUnreadableError);
    await writeFile(path, "[]");
    await expect(readOldRoom(path)).rejects.toBeInstanceOf(OldRoomUnreadableError);
  });
});

describe("copies of the room's old file (ADR-0700)", () => {
  const entry = (agentId: string) => ({ workspaceId: "wsp_a", agentId, waiting: "agt_2", atMs: 1 });

  it("keeps what a later write of the old file drops, until it has moved", async () => {
    const root = await directory();
    const [path, copies] = [resolve(root, "room-routing.json"), resolve(root, "old-room")];
    expect(copyOldRoom(path, copies)).toBe(true);
    expect(await readOldRoomCopies(copies)).toEqual({ room: EMPTY_OLD_ROOM, unreadable: false });

    await writeFile(path, JSON.stringify({ owed: [entry("agt_1"), { workspaceId: "wsp_b" }] }));
    expect(copyOldRoom(path, copies)).toBe(true);
    // As the old router writes it: without the damaged entry, and a day later without the old one.
    await writeFile(path, JSON.stringify({ owed: [entry("agt_3")] }));
    expect(copyOldRoom(path, copies)).toBe(true);
    expect(copyOldRoom(path, copies)).toBe(true);
    const { room } = await readOldRoomCopies(copies);
    expect(room.owed.map(({ agentId }) => agentId).sort()).toEqual(["agt_1", "agt_3"]);
    expect(room.malformed.map(({ workspaceId }) => workspaceId)).toEqual(["wsp_b"]);
    expect((await readdir(copies)).length).toBe(2);
    expect((await stat(resolve(copies, (await readdir(copies))[0]!))).mode & 0o777).toBe(0o600);
  });

  it("says that a copy is damaged, and reads the others", async () => {
    const root = await directory();
    const [path, copies] = [resolve(root, "room-routing.json"), resolve(root, "old-room")];
    await writeFile(path, "{");
    expect(copyOldRoom(path, copies)).toBe(true);
    await writeFile(path, JSON.stringify({ owed: [entry("agt_1")] }));
    expect(copyOldRoom(path, copies)).toBe(true);
    const read = await readOldRoomCopies(copies);
    expect(read.unreadable).toBe(true);
    expect(read.room.owed).toHaveLength(1);
  });

  it("says when it could not copy, and leaves no half copy", async () => {
    const root = await directory();
    const path = resolve(root, "room-routing.json");
    await writeFile(path, JSON.stringify({ owed: [] }));
    await writeFile(resolve(root, "old-room"), "not a directory");
    expect(copyOldRoom(path, resolve(root, "old-room"))).toBe(false);
  });

  it("copies before it moves, and before anything else of the process", async () => {
    const root = await directory();
    const environment = { LERVO_USER_STATE_DIRECTORY: root };
    const path = resolve(root, "room-routing.json");
    await writeFile(path, JSON.stringify({ owed: [entry("agt_1")] }));
    const move = moveOldRecordsAtStart(() => undefined, environment);
    await writeFile(path, JSON.stringify({ owed: [] }));
    expect((await readOldRoomCopies(resolve(root, "old-room"))).room.owed).toHaveLength(1);
    expect(move).toBeTypeOf("function");
  });

  it("lets deliveries go when the move cannot run, and says how long they waited", async () => {
    const root = await directory();
    await writeFile(resolve(root, "hosted-launches.json"), "{");
    const said: string[] = [];
    let delivered = 0;
    await moveOldRecordsAtStart((line) => said.push(line), {
      LERVO_USER_STATE_DIRECTORY: root,
    })(() => (delivered += 1));
    expect(delivered).toBeGreaterThan(0);
    expect(said[0]).toMatch(/^work_records_moved took_ms=\d+ waited_ms=\d+ moved=0$/u);
    expect(said).toContain("launch_records_unreadable");
  });
});

describe("messages that were held (ADR-0700)", () => {
  it("shows each once, in the order it was sent, to its reader alone", async () => {
    const path = resolve(await directory(), "old.json");
    expect(await keep(path, [held("b", 200), held("a", 100)])).toBe(2);
    expect(await keep(path, [held("b", 200), held("c", 300)])).toBe(1);
    expect(await oldRoomMessagesFor(path, { ...reader, agentId: "agt_x" })).toBeNull();

    const shown = (await oldRoomMessagesFor(path, reader))!;
    expect(shown.ids).toEqual(["a", "b", "c"]);
    expect(shown.text).toContain("From Orin (Adversarial Reviewer), sent 1970-01-01 00:00Z:");
    expect(shown.text.indexOf("digest-a")).toBeLessThan(shown.text.indexOf("digest-b"));
    // A turn that could not be prepared shows them again.
    expect((await oldRoomMessagesFor(path, reader))!.ids).toEqual(["a", "b", "c"]);

    await oldRoomMessagesShown(path, shown.ids, "2026-12-02T00:00:00.000Z");
    expect(await oldRoomMessagesFor(path, reader)).toBeNull();
    // The next start finds the old entry still in the routing state, and does not repeat it.
    expect(await keep(path, [held("a", 100)])).toBe(0);
    expect(await oldRoomMessagesFor(path, reader)).toBeNull();
  });

  it("says that a message cannot be read back instead of leaving it out", async () => {
    const path = resolve(await directory(), "old.json");
    await keep(path, [held("a", 100), held("b", 200, { lostFrom: "Juno" })], async () => null);
    const shown = await oldRoomMessagesFor(path, reader);
    expect(shown!.ids).toEqual(["a", "b"]);
    expect(shown!.text).toContain("Ask Orin for it");
    expect(shown!.text).toContain("Ask Juno for it");
  });

  it("keeps a turn short: the rest comes with the turns after it", async () => {
    const path = resolve(await directory(), "old.json");
    const long = async () => "가".repeat(5_000);
    await keep(
      path,
      ["a", "b", "c", "d"].map((id, index) => held(id, 100 * index)),
      long,
    );
    await keep(path, [held("e", 900)], async () => "가".repeat(9_000));
    const first = (await oldRoomMessagesFor(path, reader))!;
    expect(first.ids).toEqual(["a"]);
    expect(first.text).toContain("4 more come with your next turns.");
    await oldRoomMessagesShown(path, first.ids, "2026-12-02T00:00:00.000Z");
    expect((await oldRoomMessagesFor(path, reader))!.ids).toEqual(["b"]);
    await oldRoomMessagesShown(path, ["b", "c", "d"], "2026-12-02T00:00:00.000Z");
    const cut = (await oldRoomMessagesFor(path, reader))!;
    expect(cut.ids).toEqual(["e"]);
    expect(cut.text).toContain("The rest is cut.");
  });

  it("keeps the words as they were when it moved, so showing it reads no transcript", async () => {
    const path = resolve(await directory(), "old.json");
    let reads = 0;
    const sentAt: number[] = [];
    await keep(path, [held("a", 100)], async (_session, digest, sentAtMs) => {
      reads += 1;
      sentAt.push(sentAtMs);
      return `words of ${digest}`;
    });
    const shown = (await oldRoomMessagesFor(path, reader))!;
    expect(shown.text).toContain("words of digest-a");
    expect(reads).toBe(1);
    // The read starts from when the message was sent, not when it was held (pli_03e6289a).
    expect(sentAt).toEqual([100]);
    // Kept again at the next start, it is not read again.
    await keep(path, [held("a", 100)], async () => {
      throw new Error("a transcript was read");
    });
  });

  it("says how many were only counted", async () => {
    const path = resolve(await directory(), "old.json");
    const counted = [{ ...reader, count: 3, senders: ["Orin", "Juno"], oldestAtMs: 1 }];
    await keepOldRoomMessages(path, { held: [], counted }, said);
    expect(await keepOldRoomMessages(path, { held: [], counted }, said)).toBe(0);
    const shown = (await oldRoomMessagesFor(path, reader))!;
    expect(shown.text).toContain("3 more from Orin, Juno");
  });

  it("does not add to or show from a file it cannot read", async () => {
    const path = resolve(await directory(), "old.json");
    await writeFile(path, "{");
    await expect(keep(path, [held("a", 1)])).rejects.toThrow();
    await expect(oldRoomMessagesFor(path, reader)).rejects.toThrow();
  });
});

describe("a room with work records (ADR-0700)", () => {
  it("shows them in the prompt of their reader's session, and says when it cannot", async () => {
    const config = await directory();
    const environment = { LERVO_USER_STATE_DIRECTORY: config };
    const path = oldRoomMessagesPath(environment);
    expect(path.startsWith(config)).toBe(true);
    const session = { agentId: reader.agentId, conversationId: reader.workspaceId };
    expect(await promptOldMessages(session, environment)).toBeNull();
    await keep(path, [held("a", 1)]);
    expect(await promptOldMessages(null, environment)).toBeNull();
    const shown = (await promptOldMessages(session, environment))!;
    expect(shown.text).toContain("From Orin");
    await promptOldMessagesShown(shown, "2026-12-02T00:00:00.000Z", environment);
    expect(await promptOldMessages(session, environment)).toBeNull();
    await writeFile(path, "{");
    const broken = (await promptOldMessages(session, environment))!;
    expect(broken.text).toContain("old_messages_unreadable");
    await promptOldMessagesShown(broken, "2026-12-02T00:00:00.000Z", environment);
  });
});
