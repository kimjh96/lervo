import { spawnSync } from "node:child_process";
import { cp, lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { readEffectNotices } from "@lervo/project";
import { localProcessIdentity } from "@lervo/project-storage";
import { afterEach, describe, expect, it } from "vitest";

import { runCli } from "../src/main.js";
import { applyNodeHistoryMove } from "../src/node-history-move.js";
import {
  copyCarriedFiles,
  missingCarriedReferences,
  readEventHead,
} from "../src/node-history-move-copy.js";
import { storeMoveMarker } from "../src/node-history-move-layout.js";
import { planNodeHistoryMove } from "../src/node-history-move-plan.js";
import { restoreNodeHistoryMove } from "../src/node-history-move-restore.js";
import { NodeHistoryMove } from "../src/node-history-move-transition.js";
import { historyMoveNode, type HistoryMoveFixture } from "./node-history-move-fixture.js";
import { appendRecords } from "./node-root-move-store-fixture.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const events = (root: string) => resolve(root, ".lervo/data/events.sqlite");
const head = (root: string) => readEventHead(events(root));
let appended = 0;

/** Whether the checkout's shared event writer accepts one more record, as a hook would write it. */
async function appendOutcome(root: string): Promise<string> {
  try {
    await appendRecords(root, `probe_${++appended}`);
    return "appended";
  } catch (error) {
    return String((error as { code?: unknown }).code);
  }
}

async function quarantines(root: string): Promise<string[]> {
  return (await readdir(resolve(root, ".lervo/quarantine")).catch(() => [])).filter(
    (name) => name !== ".gitignore",
  );
}

/** A host whose every Lervo process honors the marker; the real host's table is never read. */
const noStaleWriter = async () => ({ status: "read" as const, stale: [] });
const plan = async (f: HistoryMoveFixture, nodeReady = true) =>
  planNodeHistoryMove(await f.subject(nodeReady), noStaleWriter);

async function apply(
  f: HistoryMoveFixture,
  extra: Partial<Parameters<typeof applyNodeHistoryMove>[0]> = {},
) {
  const approved = await plan(f);
  expect(approved.blockers).toEqual([]);
  return applyNodeHistoryMove({
    subject: () => f.subject(),
    planId: approved.planId,
    homeDirectory: f.home,
    ports: f.ports(),
    ...extra,
    carry: { scanWriters: noStaleWriter, ...extra.carry },
  });
}

/** Neither checkout, the configuration, the registry, nor the service kept any trace of a move. */
async function expectRolledBack(
  f: HistoryMoveFixture,
  before: Awaited<ReturnType<HistoryMoveFixture["snapshot"]>>,
  targetHead: ReturnType<typeof head>,
) {
  expect(await f.snapshot()).toEqual(before);
  expect(f.running()?.root).toBe(f.previous);
  expect(storeMoveMarker(f.previous)).toBeNull();
  expect(storeMoveMarker(f.next)).toBeNull();
  expect(head(f.next)).toEqual(targetHead);
  expect(await lstat(resolve(f.next, ".lervo/data/.history-move-staging")).catch(() => null)).toBe(
    null,
  );
  expect(await appendOutcome(f.previous)).toBe("appended");
}

describe("carrying a Node's event history into another checkout (ADR-0681)", () => {
  it("carries the history, quarantines the new checkout's own store, and moves the Node", async () => {
    const f = await historyMoveNode(roots);
    try {
      const sourceHead = head(f.previous);
      const targetHead = head(f.next);
      expect(sourceHead?.seq).toBe(41);
      expect(targetHead?.seq).toBe(3);
      const planned = await plan(f);
      expect(planned).toMatchObject({
        outcome: "ready",
        source: {
          head: sourceHead,
          carried: ["cas", "effect-notices.json", "events.sqlite"],
        },
        target: { head: targetHead },
      });
      // The plan names no path: it is read by reviewers and may be posted.
      expect(planned.writers).toEqual({ status: "read", stale: [] });
      expect(JSON.stringify(planned)).not.toContain(f.previous);
      expect(JSON.stringify(planned)).not.toContain(f.next);
      const duringCopy: string[] = [];
      const atStart: string[] = [];
      f.hooks.onStart = async (root) => {
        if (root === f.next) atStart.push(await appendOutcome(f.previous));
      };
      const receipt = await apply(f, {
        carry: {
          copyCarriedFiles: async (from, to) => {
            duringCopy.push(await appendOutcome(f.previous), await appendOutcome(f.next));
            await copyCarriedFiles(from, to);
          },
        },
      });
      // Every writer is refused while the copy runs; the old checkout stays held to the end.
      expect(duringCopy).toEqual(["project_store_moving", "project_store_moving"]);
      expect(atStart).toEqual(["project_store_moving"]);
      expect(receipt).toMatchObject({
        head: sourceHead,
        node: { service: { change: "upgraded" }, registry: { change: "moved" } },
      });
      expect(receipt.timings.refusedWindowMs).toBeGreaterThanOrEqual(0);
      expect(receipt.timings.holdMs).toBeGreaterThanOrEqual(receipt.timings.refusedWindowMs!);
      expect(f.running()?.root).toBe(f.next);
      expect(JSON.parse(await readFile(f.config, "utf8")).repositoryRoot).toBe(f.next);
      expect(head(f.next)).toEqual(sourceHead);
      // The new checkout's own three records are quarantined intact and ignored by Git.
      const [quarantine] = await quarantines(f.next);
      expect(
        readEventHead(resolve(f.next, ".lervo/quarantine", quarantine!, "data/events.sqlite")),
      ).toEqual(targetHead);
      expect(await readFile(resolve(f.next, ".lervo/quarantine/.gitignore"), "utf8")).toBe("*\n");
      // Work admission and the source gate stay with their own checkout.
      const data = await readdir(resolve(f.next, ".lervo/data"));
      expect(data).toContain("node-work-admission.sqlite");
      expect(data).not.toContain(".history-move-staging");
      // Every stored artifact a carried record names is present in the new checkout.
      expect(await missingCarriedReferences(f.previous, f.next)).toBe(0);
      expect(
        await lstat(
          resolve(f.next, ".lervo/data/cas/sha256", f.artifact.slice(0, 2), f.artifact.slice(2)),
        ),
      ).toBeTruthy();
      expect(storeMoveMarker(f.previous)).toMatchObject({
        state: "moved",
        toRoot: f.next,
        head: sourceHead,
      });
      expect(storeMoveMarker(f.next)).toBeNull();
      expect(await appendOutcome(f.previous)).toBe("project_store_moved");
      expect(await appendOutcome(f.next)).toBe("appended");
      // The carried notices come along, and the move itself is reported after the fact.
      expect((await readEffectNotices(f.next)).map((notice) => notice.effect)).toEqual([
        "replica_backup",
        "node_history_move",
      ]);
      // The old checkout keeps every record it had.
      expect(head(f.previous)).toEqual(sourceHead);
    } finally {
      await f.close();
    }
  });

  it("leaves a workstream the next read takes from the new checkout's file", async () => {
    const f = await historyMoveNode(roots);
    try {
      const refusals: string[] = [];
      const io = (stdin?: string) => ({
        cwd: f.next,
        stdout: () => undefined,
        stderr: (message: string) => refusals.push(message),
        ...(stdin === undefined ? {} : { stdin: async () => stdin }),
      });
      const draft = {
        schemaVersion: 1,
        title: "Fix the login form",
        objective: "Make the login form accept a long password.",
        status: "active",
        blockers: [],
        nextActions: [],
        references: [],
        pendingApprovals: [],
        pendingDecisions: [],
      };
      await runCli(
        ["workstream", "start", "--stdin", "--apply-now", "--json"],
        io(JSON.stringify(draft)),
      );
      expect(refusals).toEqual([]);
      const file = resolve(f.next, ".lervo/state/workstreams/current.json");
      const kept = await readFile(file, "utf8");
      await apply(f);
      const sourceHead = head(f.next);

      await runCli(["workstream", "current", "--json"], io());

      expect(refusals).toEqual([]);
      expect(head(f.next)?.seq).toBe(sourceHead!.seq + 1);
      expect(await readFile(file, "utf8")).toBe(kept);
      expect(await quarantines(f.next)).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  it("undoes the move when the old checkout's head changes while the move holds it", async () => {
    const f = await historyMoveNode(roots);
    try {
      const before = await f.snapshot();
      const targetHead = head(f.next);
      const marker = resolve(f.previous, ".lervo/data/store-move.json");
      // A writer that predates the marker, such as an older CLI, appends anyway.
      f.hooks.onStart = async (root) => {
        if (root !== f.next) return;
        const bytes = await readFile(marker);
        await rm(marker);
        await appendRecords(f.previous, "older_cli");
        await writeFile(marker, bytes);
      };
      await expect(apply(f)).rejects.toMatchObject({ code: "node_history_move_source_drifted" });
      f.hooks.onStart = async () => undefined;
      await expectRolledBack(f, before, targetHead);
      expect(head(f.previous)?.seq).toBe(43);
      expect(await quarantines(f.next)).toEqual([]);
    } finally {
      await f.close();
    }
  });

  it("undoes the move when the moved Node is not ready within the short cap", async () => {
    const f = await historyMoveNode(roots);
    try {
      const before = await f.snapshot();
      const targetHead = head(f.next);
      await expect(
        apply(f, { ports: f.ports(false), readinessLimitMs: 5_000 }),
      ).rejects.toMatchObject({
        code: "node_fleet_readiness_timeout",
        details: { readiness: { observations: 10 } },
      });
      await expectRolledBack(f, before, targetHead);
    } finally {
      await f.close();
    }
  });

  it.each([
    [
      "the copy fails",
      {
        copyCarriedFiles: async () => {
          throw new Error("disk full");
        },
      },
      "node_history_move_copy_failed",
    ],
    [
      "a named artifact is missing",
      { missingCarriedReferences: async () => 1 },
      "node_history_move_cas_incomplete",
    ],
  ])(
    "restarts the old Node unchanged when %s before the moved Node starts",
    async (_case, carry, code) => {
      const f = await historyMoveNode(roots);
      try {
        const before = await f.snapshot();
        const targetHead = head(f.next);
        await expect(apply(f, { carry })).rejects.toMatchObject({ code });
        await expectRolledBack(f, before, targetHead);
        // An unchanged or absent copy is deleted, so no quarantine is left behind.
        expect(await quarantines(f.next)).toEqual([]);
      } finally {
        await f.close();
      }
    },
  );

  it("keeps a copy that gained records when the move is undone", async () => {
    const f = await historyMoveNode(roots);
    try {
      const targetHead = head(f.next);
      // The moved Node records into the carried store before its readiness times out.
      f.hooks.onStart = async (root) => {
        if (root === f.next) await appendRecords(f.next, "moved_node");
      };
      await expect(
        apply(f, { ports: f.ports(false), readinessLimitMs: 2_000 }),
      ).rejects.toMatchObject({ code: "node_fleet_readiness_timeout" });
      expect(head(f.next)).toEqual(targetHead);
      const [quarantine] = await quarantines(f.next);
      expect(
        readEventHead(
          resolve(f.next, ".lervo/quarantine", quarantine!, "carried-data/events.sqlite"),
        )?.seq,
      ).toBe(42);
    } finally {
      await f.close();
    }
  });

  it("counts a named artifact the new checkout lacks", async () => {
    const f = await historyMoveNode(roots);
    try {
      await apply(f);
      await rm(
        resolve(f.next, ".lervo/data/cas/sha256", f.artifact.slice(0, 2), f.artifact.slice(2)),
      );
      expect(await missingCarriedReferences(f.previous, f.next)).toBe(1);
    } finally {
      await f.close();
    }
  });
});

describe("planning a history move (ADR-0681)", () => {
  it("blocks a move whose stores already match, an unknown data entry, and an unready Node", async () => {
    const f = await historyMoveNode(roots);
    try {
      await mkdir(resolve(f.previous, ".lervo/data/replay"), { recursive: true });
      const blocked = await plan(f, false);
      expect(blocked.outcome).toBe("blocked");
      expect(blocked.blockers.map((blocker) => blocker.code)).toEqual([
        "node_history_move_node_unhealthy",
        "node_history_move_store_unrecognized",
      ]);
      await rm(resolve(f.previous, ".lervo/data/replay"), { recursive: true });
      await rm(resolve(f.next, ".lervo/data"), { recursive: true });
      await cp(resolve(f.previous, ".lervo/data"), resolve(f.next, ".lervo/data"), {
        recursive: true,
      });
      expect((await plan(f)).blockers.map((blocker) => blocker.code)).toEqual([
        "node_history_move_not_needed",
      ]);
    } finally {
      await f.close();
    }
  });

  it("refuses an apply whose plan changed, before anything is written", async () => {
    const f = await historyMoveNode(roots);
    try {
      const before = await f.snapshot();
      const planned = await plan(f);
      await writeFile(resolve(f.previous, ".lervo/data/report-storage.json"), "{}\n");
      await expect(
        applyNodeHistoryMove({
          subject: () => f.subject(),
          planId: planned.planId,
          homeDirectory: f.home,
          ports: f.ports(),
          carry: { scanWriters: noStaleWriter },
        }),
      ).rejects.toMatchObject({ code: "node_history_move_plan_stale" });
      expect(await f.snapshot()).toEqual(before);
      expect(storeMoveMarker(f.previous)).toBeNull();
      expect(await readdir(resolve(f.next, ".lervo/data"))).not.toContain(".history-move-staging");
    } finally {
      await f.close();
    }
  });
});

describe("refusing writers that ignore the marker (ADR-0680)", () => {
  const stale = {
    pid: 4242,
    kind: "application_serve" as const,
    cliVersion: "0.73.0",
    markerSupport: "missing" as const,
  };

  it("blocks the plan while a writer on older code runs, naming only its pid, kind, and version", async () => {
    const f = await historyMoveNode(roots);
    try {
      const scans: unknown[] = [];
      const blocked = await planNodeHistoryMove(await f.subject(), async (input) => {
        scans.push(input);
        return { status: "read", stale: [stale] };
      });
      // The Node being moved is the one exception, because the move stops it first.
      expect(scans).toEqual([
        { roots: [f.previous, f.next], exclude: { nodeConfigPath: f.config } },
      ]);
      expect(blocked.outcome).toBe("blocked");
      expect(blocked.writers).toEqual({ status: "read", stale: [stale] });
      const [blocker] = blocked.blockers;
      expect(blocker?.code).toBe("node_history_move_stale_writer_running");
      expect(blocker?.message).toContain("application_serve pid 4242 0.73.0 (missing)");
      expect(JSON.stringify(blocked)).not.toContain(f.previous);
    } finally {
      await f.close();
    }
  });

  it("blocks the plan when the process table cannot be read", async () => {
    const f = await historyMoveNode(roots);
    try {
      const blocked = await planNodeHistoryMove(await f.subject(), async () => ({
        status: "unreadable",
      }));
      expect(blocked.blockers.map((blocker) => blocker.code)).toEqual([
        "node_history_move_writers_unreadable",
      ]);
    } finally {
      await f.close();
    }
  });

  it.each([
    [{ status: "read" as const, stale: [stale] }, "node_history_move_stale_writer_running"],
    [{ status: "unreadable" as const }, "node_history_move_writers_unreadable"],
  ])("checks again inside the freeze and undoes the move (%j)", async (inside, code) => {
    const f = await historyMoveNode(roots);
    try {
      const before = await f.snapshot();
      const targetHead = head(f.next);
      const scans: unknown[] = [];
      let calls = 0;
      await expect(
        apply(f, {
          carry: {
            scanWriters: async (input) => {
              scans.push(input);
              return ++calls === 1 ? { status: "read", stale: [] } : inside;
            },
          },
        }),
      ).rejects.toMatchObject({ code });
      // Plan again at apply, then inside the freeze with nothing excluded.
      expect(scans.at(-1)).toEqual({ roots: [f.previous, f.next] });
      await expectRolledBack(f, before, targetHead);
    } finally {
      await f.close();
    }
  });
});

describe("restoring after a history move (ADR-0681)", () => {
  it("lets the old checkout write again once its moved marker is removed", async () => {
    const f = await historyMoveNode(roots);
    try {
      await apply(f);
      expect(await appendOutcome(f.previous)).toBe("project_store_moved");
      expect(await restoreNodeHistoryMove(f.previous)).toMatchObject({ restored: "moved" });
      expect(await appendOutcome(f.previous)).toBe("appended");
      expect(await restoreNodeHistoryMove(f.previous)).toMatchObject({ restored: "none" });
    } finally {
      await f.close();
    }
  });

  it("undoes an interrupted move only after the process that held it is gone", async () => {
    const f = await historyMoveNode(roots);
    try {
      const targetHead = head(f.next);
      const move = new NodeHistoryMove({
        moveId: "hmv_0123456789ab",
        projectId: "prj_argo12345678",
        sourceRoot: f.previous,
        targetRoot: f.next,
        carry: {
          scanWriters: noStaleWriter,
          copyCarriedFiles: async (from, to) => {
            await copyCarriedFiles(from, to);
            throw new Error("the mover was killed");
          },
        },
      });
      await move.stageCas();
      await expect(move.carry()).rejects.toThrow();
      await expect(restoreNodeHistoryMove(f.next)).rejects.toMatchObject({
        code: "node_history_move_in_progress",
      });
      const dead = { ...localProcessIdentity(), pid: spawnSync("true").pid! };
      for (const root of [f.previous, f.next]) {
        const path = resolve(root, ".lervo/data/store-move.json");
        const marker = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
        await writeFile(path, JSON.stringify({ ...marker, mover: dead }));
      }
      expect(await restoreNodeHistoryMove(f.next)).toMatchObject({ restored: "target" });
      expect(await restoreNodeHistoryMove(f.previous)).toMatchObject({ restored: "source" });
      expect(head(f.next)).toEqual(targetHead);
      expect(await appendOutcome(f.next)).toBe("appended");
      expect(await appendOutcome(f.previous)).toBe("appended");
    } finally {
      await f.close();
    }
  });
});

describe("lervo repository node move-history (ADR-0681)", () => {
  it("requires --write to apply or restore and the exact plan ID to apply", async () => {
    const f = await historyMoveNode(roots);
    try {
      await apply(f);
      const errors: string[] = [];
      const outputs: string[] = [];
      const io = {
        cwd: f.next,
        stdout: (text: string) => void outputs.push(text),
        stderr: (text: string) => void errors.push(text),
      };
      const run = (...args: string[]) =>
        runCli(["repository", "node", "move-history", ...args], io);
      expect(await run("apply", "--root", f.next, "--write")).toBe(1);
      expect(await run("restore", "--root", f.previous)).toBe(1);
      expect(await run("plan", "--root", "relative/path")).toBe(1);
      expect(errors.every((text) => text.includes("arguments are invalid"))).toBe(true);
      expect(storeMoveMarker(f.previous)).toMatchObject({ state: "moved" });
      expect(await run("restore", "--root", f.previous, "--write", "--json")).toBe(0);
      expect(JSON.parse(outputs.at(-1)!)).toMatchObject({ restored: "moved" });
      expect(storeMoveMarker(f.previous)).toBeNull();
    } finally {
      await f.close();
    }
  });
});
