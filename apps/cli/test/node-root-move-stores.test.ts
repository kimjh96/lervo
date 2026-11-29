import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import { recordCheckoutEvent } from "./event-history-fixture.js";
import { compareRootMoveEventStores, decideRootMoveStores } from "../src/node-root-move-stores.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const head = (eventId: string, seq: number) => ({ eventId, seq, eventHash: `sha256:${eventId}` });

const projectId = "prj_argostores01";

/** One checkout of the project with its own history of `events` recorded events. */
async function checkout(root: string, events: number): Promise<void> {
  await mkdir(root, { recursive: true });
  await applyInitPlan(await createInitPlan({ root, name: "argo", projectId }));
  for (let index = 0; index < events; index += 1) await recordCheckoutEvent(root);
}

/** The registered checkout the Node works in, with three recorded events. */
async function registered() {
  const parent = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-root-move-stores-")));
  roots.push(parent);
  const source = resolve(parent, "orca/argo");
  await checkout(source, 3);
  return { parent, source };
}

/** Bytes of the store files a read must never change. */
async function storeBytes(root: string): Promise<string[]> {
  return Promise.all(
    ["events.sqlite", "events.sqlite-wal"].map(async (name) =>
      createHash("sha256")
        .update(await readFile(resolve(root, ".lervo/data", name)).catch(() => Buffer.from("")))
        .digest("hex"),
    ),
  );
}

describe("comparing checkout event stores before a Node move (ADR-0672)", () => {
  it("decides from the genesis event and whether the source chain holds the target head", () => {
    const source = { lineage: { genesisEventId: "evt_a", eventCount: 9 }, head: head("evt_i", 9) };
    const empty = { lineage: { genesisEventId: null, eventCount: 0 }, head: null };
    const prefix = { lineage: { genesisEventId: "evt_a", eventCount: 4 }, head: head("evt_d", 4) };
    const other = { lineage: { genesisEventId: "evt_x", eventCount: 4 }, head: head("evt_d", 4) };
    expect(decideRootMoveStores(source, empty, false)).toBe("compatible");
    expect(decideRootMoveStores(source, prefix, true)).toBe("compatible");
    expect(decideRootMoveStores(source, prefix, false)).toBe("diverged");
    expect(decideRootMoveStores(source, other, true)).toBe("diverged");
  });

  it("reports a new checkout without an event store as absent", async () => {
    const f = await registered();
    const target = resolve(f.parent, "Lervo/argo");
    await mkdir(resolve(target, ".lervo"), { recursive: true });
    await cp(resolve(f.source, ".lervo/project.yaml"), resolve(target, ".lervo/project.yaml"));
    await expect(compareRootMoveEventStores(f.source, target)).resolves.toEqual({
      status: "absent",
    });
  });

  it("accepts a copy whose history is a prefix of the registered checkout's", async () => {
    const f = await registered();
    const target = resolve(f.parent, "Lervo/argo");
    await cp(f.source, target, { recursive: true });
    // The registered checkout goes on recording after the copy; the copy stays on its chain.
    await recordCheckoutEvent(f.source);
    const before = await storeBytes(f.source);
    const compared = await compareRootMoveEventStores(f.source, target);
    expect(compared).toMatchObject({ status: "compatible" });
    if (compared.status !== "compatible") throw new Error("not compatible");
    expect(compared.target.genesisEventId).toBe(compared.source.genesisEventId);
    expect(compared.target.eventCount).toBe(compared.source.eventCount - 1);
    expect(await storeBytes(f.source)).toEqual(before);
  });

  it("refuses a copy that recorded its own events after it left the chain", async () => {
    const f = await registered();
    const target = resolve(f.parent, "Lervo/argo");
    await cp(f.source, target, { recursive: true });
    await recordCheckoutEvent(target);
    const compared = await compareRootMoveEventStores(f.source, target);
    expect(compared).toMatchObject({ status: "diverged" });
    if (compared.status !== "diverged") throw new Error("not diverged");
    expect(compared.target.genesisEventId).toBe(compared.source.genesisEventId);
    expect(compared.target.eventCount).toBe(compared.source.eventCount + 1);
  });

  it("refuses a checkout initialized with its own history for the same project", async () => {
    const f = await registered();
    const target = resolve(f.parent, "Lervo/argo");
    await checkout(target, 2);
    const before = await storeBytes(f.source);
    const compared = await compareRootMoveEventStores(f.source, target);
    expect(compared).toMatchObject({ status: "diverged" });
    if (compared.status !== "diverged") throw new Error("not diverged");
    expect(compared.target.genesisEventId).not.toBe(compared.source.genesisEventId);
    expect(compared.source.eventCount).toBe(3);
    expect(compared.target.eventCount).toBe(2);
    // Identifiers and counts only: no event type, payload, or actor leaves the stores.
    expect(Object.keys(compared.source).sort()).toEqual(["eventCount", "genesisEventId"]);
    expect(await storeBytes(f.source)).toEqual(before);
  });
});
