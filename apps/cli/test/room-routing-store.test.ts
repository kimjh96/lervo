import { mkdtemp, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  applyRoutingChange,
  EMPTY_ROUTING_STATE,
  type RoutingState,
} from "../src/room-routing-state.js";
import { createOperatingAttentionReport } from "../src/operating-attention-projection.js";
import { roomRoutingFile, RoomRoutingStore, type RoutingFile } from "../src/room-routing-store.js";
import {
  KEPT_UNREADABLE_ROUTING_FILES,
  readUnreadableRouting,
  roomRoutingAttentionItems,
} from "../src/room-routing-unreadable.js";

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
    store.owe("wsp_1", "agt_ciel", "agt_elio");
    await store.sync();
    expect(store.owedBy("wsp_1", "agt_ciel")).toEqual(["agt_elio"]);
    expect(file.kept().owed).toEqual([]);
    file.fail(false);
    await store.sync();
    expect(file.kept().owed.map((owed) => owed.waiting)).toEqual(["agt_elio"]);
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
    const first = store.sync().then(() => store.owe("wsp_1", "agt_ciel", "agt_late"));
    await first;
    while (tasks.length > 0) await Promise.all(tasks.splice(0));
    expect(file.kept().owed.map((owed) => owed.waiting)).toEqual(["agt_late"]);
  });

  it("gives a mention's claim to one of two processes, under the file", async () => {
    const file = sharedFile();
    const old = new RoomRoutingStore(() => 5, file);
    const current = new RoomRoutingStore(() => 6, file);
    // Both saw the turn end before either read what the other wrote.
    const claims = await Promise.all([old.claim("mnt_1"), current.claim("mnt_1")]);
    expect(claims.filter((by) => by !== null)).toHaveLength(1);
    expect(file.kept().answered).toHaveLength(1);
    // Whoever asks again is refused at once, from memory.
    expect(old.claim("mnt_1")).toBeNull();
    expect(current.claim("mnt_1")).toBeNull();
  });

  /** Two processes over one file; the test says which of them still runs. */
  function upgrading() {
    const file = sharedFile();
    const ended = new Set<string>();
    const alive = (holder: string) => !ended.has(holder);
    const old = new RoomRoutingStore(() => 5, file, undefined, alive);
    const current = new RoomRoutingStore(() => 6, file, undefined, alive);
    old.delivered({
      depth: 1,
      eventId: "evt_1",
      mention,
      deliveredAtMs: 5,
      mentionId: "mnt_1",
      sessionId: "s-ciel",
    });
    return { file, old, current, end: (store: RoomRoutingStore) => void ended.add(store.holder) };
  }

  it("keeps a claimed turn open until it is closed, and takes over a claim whose process ended", async () => {
    const { file, old, current, end } = upgrading();
    expect(await old.claim("mnt_1")).toEqual(expect.any(String));
    // Claimed, not closed: the turn is still open, and held by a process that runs.
    await current.sync();
    const [open] = current.open("s-ciel");
    expect(open?.claim?.holder).toBe(old.holder);
    expect(open === undefined ? null : current.claimed(open)).toBe(true);
    expect(current.claim("mnt_1")).toBeNull();
    expect(old.claim("mnt_1")).toBeNull();

    // The old process ends before it answers: the claim is taken over, and closed once.
    end(old);
    expect(open === undefined ? null : current.claimed(open)).toBe(false);
    const by = await current.claim("mnt_1");
    expect(by).toEqual(expect.any(String));
    const closed = current.close("mnt_1", by ?? "", () => current.settle("wsp_1", "agt_ciel", "x"));
    expect(await closed.closed).toBe(true);
    expect(file.kept().receipts).toEqual([]);
    expect(file.kept().answered.map((answered) => answered.mentionId)).toEqual(["mnt_1"]);
    expect(current.claim("mnt_1")).toBeNull();
  });

  it("refuses the close of a process whose claim was taken over, and keeps nothing of its routing", async () => {
    const { file, old, current, end } = upgrading();
    const first = await old.claim("mnt_1");
    // The holder check reports the old process gone, and the current one takes the claim over.
    end(old);
    await current.sync();
    const second = await current.claim("mnt_1");
    expect(second).toEqual(expect.any(String));
    // The old process, which was only slow, has read the state since and now closes its turn.
    await old.sync();
    const late = old.close("mnt_1", first ?? "", () => {
      old.owe("wsp_1", "agt_arin", "agt_ciel");
      return "the old process's routing";
    });
    expect(await late.closed).toBe(false);
    // The mention stays open for the claim that holds it, and nothing the old routing changed
    // is kept: not in the file, and not in the old process's own copy once it read the file.
    expect(file.kept().receipts.map((turn) => turn.claim?.by)).toEqual([second]);
    expect(file.kept().answered).toEqual([]);
    expect(file.kept().owed).toEqual([]);
    expect(old.owedBy("wsp_1", "agt_arin")).toEqual([]);

    const closed = current.close("mnt_1", second ?? "", () => {
      current.owe("wsp_1", "agt_elio", "agt_ciel");
      return "the current process's routing";
    });
    expect(await closed.closed).toBe(true);
    expect(file.kept().receipts).toEqual([]);
    expect(file.kept().answered).toEqual([{ mentionId: "mnt_1", atMs: 6, by: second }]);
    expect(file.kept().owed.map((owed) => owed.agentId)).toEqual(["agt_elio"]);
  });

  it("gives a turn to one of two processes that claim it at once", async () => {
    const { file, old, current } = upgrading();
    await current.sync();
    const claims = await Promise.all([old.claim("mnt_1"), current.claim("mnt_1")]);
    expect(claims.filter((by) => by !== null)).toHaveLength(1);
    expect(file.kept().receipts.map((turn) => turn.claim?.by)).toEqual(claims.filter(Boolean));
  });

  it("decides a claim at once without a file, and alone when the file cannot be written", async () => {
    const memory = new RoomRoutingStore(() => 5);
    expect(memory.claim("mnt_1")).toEqual(expect.any(String));
    expect(memory.claim("mnt_1")).toBeNull();

    const file = sharedFile();
    const store = new RoomRoutingStore(() => 5, file);
    file.fail(true);
    expect(await store.claim("mnt_2")).toEqual(expect.any(String));
    expect(await store.claim("mnt_2")).toBeNull();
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
    const by = store.claim("mnt_1");
    store.close("mnt_1", typeof by === "string" ? by : "", () => undefined);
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

  it("sets each file it cannot read as a whole aside, never over one the owner may not have seen", async () => {
    const directory = await mkdtemp(join(tmpdir(), "lervo-room-routing-"));
    try {
      const path = join(directory, "room-routing.json");
      const kept = (name: string) => `${path}.unreadable.${name}`;
      const now = new Date("2026-11-30T06:30:00.000Z");
      let clock = 100;
      // No file, and a file that reads: nothing is set aside.
      const file = roomRoutingFile(path, () => clock);
      await file.update([], EMPTY_ROUTING_STATE);
      const made = { deliveryId: "dlv_1", depth: 1, from: "Elio", atMs: 100 };
      const held = await file.update([{ kind: "made", delivery: made }], EMPTY_ROUTING_STATE);
      expect(await readUnreadableRouting(path, now)).toEqual([]);
      expect(roomRoutingAttentionItems(null)).toEqual([]);

      // Unparseable, and parseable but no routing state at all: each is set aside, the room
      // goes on from what the process holds, and the next change writes the file whole again.
      const unreadable = ["{ not json", "[]", "{ 3", "{ 4", "{ 5", "{ 6"];
      for (const content of unreadable) {
        clock += 1;
        await writeFile(path, content, { mode: 0o600 });
        expect(await file.update([], held)).toEqual(held);
        await file.update([{ kind: "made", delivery: { ...made, deliveryId: "dlv_2" } }], held);
        const written = JSON.parse(await readFile(path, "utf8")) as { deliveries: unknown[] };
        expect(written.deliveries).toHaveLength(2);
      }

      // The first four keep their own names for good. Later ones share one name, so the fifth
      // gave way to the sixth and none of the first four did.
      const names = ["101", "102", "103", "104", "latest"];
      expect(KEPT_UNREADABLE_ROUTING_FILES).toBe(4);
      for (const [index, name] of names.entries()) {
        expect(await readFile(kept(name), "utf8")).toBe(unreadable[index === 4 ? 5 : index]);
        expect((await stat(kept(name))).mode & 0o777).toBe(0o600);
      }
      const found = await readUnreadableRouting(path, new Date(Date.now() + 90_000));
      expect(found.map((one) => one.name)).toEqual(names);
      expect(found.map((one) => one.path)).toEqual(names.map(kept));
      expect(found[0]?.ageSeconds).toBeGreaterThanOrEqual(89);

      const report = createOperatingAttentionReport({
        projectId: "prj_0123456789abcdef",
        workstream: null,
        workstreamFreshness: null,
        canonicalization: { coverage: "complete", candidates: [] },
        knowledgeLifecycle: { coverage: "complete", issues: [] },
        unreadableRoomRouting: found,
        observedAt: now,
      });
      expect(report.status).toBe("action_required");
      expect(report.summary.userActionCount).toBe(5);
      const items = report.items.filter((item) => item.kind === "room_routing_unreadable");
      expect(items.map((item) => item.path).sort()).toEqual(names.map(kept).sort());
      for (const item of items) {
        expect(item).toMatchObject({
          state: "action_required",
          actionOwner: "user",
          requiresUserAction: true,
          blocking: false,
          attribution: expect.objectContaining({ actor: "owner", consequence: "owner_host_file" }),
        });
        expect(item.instruction).toContain(item.path);
        expect(item.instruction.includes("was replaced")).toBe(item.path === kept("latest"));
      }

      // The owner removes the files, and the items are gone.
      await Promise.all(names.map((name) => unlink(kept(name))));
      expect(await readUnreadableRouting(path, now)).toEqual([]);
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
