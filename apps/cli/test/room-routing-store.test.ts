import { mkdtemp, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  applyRoutingChange,
  EMPTY_ROUTING_STATE,
  type RoutingState,
} from "../src/room-routing-state.js";
import { roomRoutingFile, RoomRoutingStore, type RoutingFile } from "../src/room-routing-store.js";

/** A file two stores share, as two resident processes share the one beside the launch records. */
function sharedFile(): RoutingFile & {
  kept: () => RoutingState;
  fail: (failing: boolean) => void;
} {
  let kept = EMPTY_ROUTING_STATE;
  let failing = false;
  return {
    update: (changes) => {
      if (failing) return Promise.reject(new Error("busy"));
      kept = changes.reduce(applyRoutingChange, kept);
      return Promise.resolve(kept);
    },
    kept: () => kept,
    fail: (next) => {
      failing = next;
    },
  };
}

const mention = {
  repositoryRoot: "/repo",
  provider: "claude",
  workspaceId: "wsp_1",
  fromAgentId: "agt_elio",
  toAgentId: "agt_ciel",
  joins: false,
};

describe("the routing store", () => {
  it("answers from memory at once, and a later process reads what it left", async () => {
    const file = sharedFile();
    const first = new RoomRoutingStore(() => 5, file);
    first.owe("wsp_1", "agt_ciel", "agt_elio");
    first.made({ deliveryId: "dlv_1", depth: 1, from: "Elio", mention });
    expect(first.owedBy("wsp_1", "agt_ciel")).toEqual(["agt_elio"]);
    await first.sync();

    const second = new RoomRoutingStore(() => 9, file);
    expect(second.owedBy("wsp_1", "agt_ciel")).toEqual([]);
    await second.sync();
    expect(second.owedBy("wsp_1", "agt_ciel")).toEqual(["agt_elio"]);
    expect(second.take("dlv_1")).toMatchObject({ deliveryId: "dlv_1", depth: 1, mention });
    expect(second.take("dlv_1")).toBeUndefined();
  });

  it("takes what another process changed without undoing it", async () => {
    const file = sharedFile();
    const old = new RoomRoutingStore(() => 5, file);
    const current = new RoomRoutingStore(() => 5, file);
    old.owe("wsp_1", "agt_ciel", "agt_elio");
    await old.sync();
    await current.sync();
    // The current process routes the answer; the old one, still draining, asks something else.
    current.settle("wsp_1", "agt_ciel", "agt_elio");
    old.owe("wsp_1", "agt_arin", "agt_ciel");
    await Promise.all([current.sync(), old.sync()]);
    await Promise.all([current.sync(), old.sync()]);
    for (const store of [old, current]) {
      expect(store.owedBy("wsp_1", "agt_ciel")).toEqual([]);
      expect(store.owedBy("wsp_1", "agt_arin")).toEqual(["agt_ciel"]);
    }
  });

  it("keeps its changes when the file cannot be written, and writes them at the next try", async () => {
    const file = sharedFile();
    const store = new RoomRoutingStore(() => 5, file);
    file.fail(true);
    store.close("mnt_1");
    await store.sync();
    expect(store.isAnswered("mnt_1")).toBe(true);
    expect(file.kept().answered).toEqual([]);
    file.fail(false);
    await store.sync();
    expect(file.kept().answered).toEqual([{ mentionId: "mnt_1", atMs: 5 }]);
  });

  it("writes a change that arrives just as an earlier write ends", async () => {
    const file = sharedFile();
    const tasks: Promise<void>[] = [];
    const store = new RoomRoutingStore(
      () => 5,
      file,
      (task) => void tasks.push(task),
    );
    // The change is made in the turn of the loop where the first write's pump has just ended.
    const first = store.sync().then(() => store.close("mnt_late"));
    await first;
    while (tasks.length > 0) await Promise.all(tasks.splice(0));
    expect(file.kept().answered.map((answered) => answered.mentionId)).toEqual(["mnt_late"]);
  });

  it("gives a mention's claim to one of two processes, under the file", async () => {
    const file = sharedFile();
    const old = new RoomRoutingStore(() => 5, file);
    const current = new RoomRoutingStore(() => 6, file);
    // Both saw the turn end before either read what the other wrote.
    const claims = await Promise.all([old.claim("mnt_1"), current.claim("mnt_1")]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(file.kept().answered).toHaveLength(1);
    // Whoever asks again is refused at once, from memory.
    expect(old.claim("mnt_1")).toBe(false);
    expect(current.claim("mnt_1")).toBe(false);
  });

  it("keeps a claimed turn open until it is closed, and takes over a claim whose process ended", async () => {
    const file = sharedFile();
    const turn = { depth: 1, eventId: "evt_1", mention, deliveredAtMs: 5 };
    const ended = new Set<string>();
    const alive = (holder: string) => !ended.has(holder);
    const old = new RoomRoutingStore(() => 5, file, undefined, alive);
    const current = new RoomRoutingStore(() => 6, file, undefined, alive);
    old.delivered({ ...turn, mentionId: "mnt_1", sessionId: "s-ciel" });
    expect(await old.claim("mnt_1")).toBe(true);
    // Claimed, not closed: the turn is still open, and held by a process that runs.
    await current.sync();
    const [open] = current.open("s-ciel");
    expect(open?.claim?.holder).toBe(old.holder);
    expect(open === undefined ? null : current.claimed(open)).toBe(true);
    expect(current.claim("mnt_1")).toBe(false);
    expect(old.claim("mnt_1")).toBe(false);

    // The old process ends before it answers: the claim is taken over, and closed once.
    ended.add(old.holder);
    expect(open === undefined ? null : current.claimed(open)).toBe(false);
    expect(await current.claim("mnt_1")).toBe(true);
    current.close("mnt_1");
    await current.sync();
    expect(file.kept().receipts).toEqual([]);
    expect(file.kept().answered.map((answered) => answered.mentionId)).toEqual(["mnt_1"]);
    expect(current.claim("mnt_1")).toBe(false);
  });

  it("decides a claim at once without a file, and alone when the file cannot be written", async () => {
    const memory = new RoomRoutingStore(() => 5);
    expect(memory.claim("mnt_1")).toBe(true);
    expect(memory.claim("mnt_1")).toBe(false);

    const file = sharedFile();
    const store = new RoomRoutingStore(() => 5, file);
    file.fail(true);
    expect(await store.claim("mnt_2")).toBe(true);
    expect(await store.claim("mnt_2")).toBe(false);
    file.fail(false);
    await store.sync();
    expect(file.kept().answered.map((answered) => answered.mentionId)).toEqual(["mnt_2"]);
  });

  it("lists the delivered turns still open, by session", async () => {
    const store = new RoomRoutingStore(() => 5);
    const turn = { depth: 1, eventId: "evt_1", mention, deliveredAtMs: 5 };
    store.delivered({ ...turn, mentionId: "mnt_1", sessionId: "s-ciel" });
    store.delivered({ ...turn, mentionId: "mnt_2", sessionId: "s-arin" });
    expect(store.open("s-ciel").map((item) => item.mentionId)).toEqual(["mnt_1"]);
    store.close("mnt_1");
    expect(store.open().map((item) => item.mentionId)).toEqual(["mnt_2"]);
    await store.sync();
  });
});

describe("the routing state file", () => {
  it("keeps what the process holds when the file disappears while it runs", async () => {
    const directory = await mkdtemp(join(tmpdir(), "lervo-room-routing-"));
    try {
      const path = join(directory, "room-routing.json");
      const store = new RoomRoutingStore(Date.now, roomRoutingFile(path));
      store.owe("wsp_1", "agt_ciel", "agt_elio");
      await store.sync();
      await unlink(path);
      // Every turn's start reads the state again.
      await store.sync();
      expect(store.owedBy("wsp_1", "agt_ciel")).toEqual(["agt_elio"]);
      // An unreadable copy is no different, and the next change writes the file whole again.
      await writeFile(path, "{ not json", { mode: 0o600 });
      await store.sync();
      expect(store.owedBy("wsp_1", "agt_ciel")).toEqual(["agt_elio"]);
      store.owe("wsp_1", "agt_arin", "agt_ciel");
      await store.sync();
      const written = JSON.parse(await readFile(path, "utf8")) as { owed: { waiting: string }[] };
      expect(written.owed.map((owed) => owed.waiting)).toEqual(["agt_elio", "agt_ciel"]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("is owner-only, holds no message text, and survives an unreadable copy", async () => {
    const directory = await mkdtemp(join(tmpdir(), "lervo-room-routing-"));
    try {
      const path = join(directory, "room-routing.json");
      const file = roomRoutingFile(path, () => 100);
      expect(await file.update([], EMPTY_ROUTING_STATE)).toEqual(EMPTY_ROUTING_STATE);
      await file.update(
        [{ kind: "made", delivery: { deliveryId: "dlv_1", depth: 1, from: "Elio", atMs: 100 } }],
        EMPTY_ROUTING_STATE,
      );
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      const written = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
      expect(written.schemaVersion).toBe(1);
      expect(written.deliveries).toEqual([
        { deliveryId: "dlv_1", depth: 1, from: "Elio", atMs: 100 },
      ]);
      // A copy that cannot be read holds what the caller holds.
      await writeFile(path, "{ not json", { mode: 0o600 });
      const held = { ...EMPTY_ROUTING_STATE, answered: [{ mentionId: "mnt_1", atMs: 100 }] };
      expect(await file.update([], held)).toEqual(held);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
