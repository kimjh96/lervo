import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan, resolveProjectPaths } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import {
  assignWork,
  EMPTY_WORK_LEDGER,
  finishWork,
  foldWorkLedger,
  ownersWork,
  ownerWrote,
  pendingWorkCalls,
  derivedMap,
  RECORD_SHAPE,
  type WorkLedger,
  type WorkMove,
  type WorkRecord,
} from "@lervo/repository-knowledge";
import { registerRepository } from "@lervo/repository-registry";
import { afterEach, describe, expect, it } from "vitest";

import { recordHostedLaunch, type HostedLaunchRecord } from "../src/hosted-launch-records.js";
import {
  closedConversations,
  readWorkAttention,
  staleResultCommits,
} from "../src/work-attention.js";
import { workAttentionItems } from "../src/work-attention-items.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

const now = new Date("2026-12-02T10:00:00.000Z");
const juno = { kind: "agent", agentId: "agt_juno", workspaceId: "wsp_room" } as const;
const itemId = "pli_0123456789abcdef01234567";

function ledgerWith(code: string | null) {
  const move = ownerWrote(EMPTY_WORK_LEDGER, {
    agent: juno,
    itemId,
    title: "The owner's message",
    startsTurn: false,
    now: now.toISOString(),
  });
  if (!move.ok) throw new Error(move.code);
  const missed =
    code === null
      ? []
      : [{ type: "plan.work.undelivered" as const, payload: { itemId, revision: 1, code } }];
  return foldWorkLedger([...move.events, ...missed]);
}

async function host(...names: string[]) {
  const directory = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-work-attention-")));
  directories.push(directory);
  const registryPath = resolve(directory, "repositories.json");
  const roots: string[] = [];
  for (const name of names) {
    const root = await realpath(await mkdtemp(resolve(directory, name)));
    await applyInitPlan(await createInitPlan({ root, projectId: `prj_${name}attention1` }));
    await (await openProjectStorage(root)).close();
    await registerRepository({ registryPath, repositoryRoot: root });
    roots.push(root);
  }
  return { registryPath, roots };
}

function applied(ledger: WorkLedger, move: WorkMove): WorkLedger {
  if (!move.ok) throw new Error(move.code);
  return foldWorkLedger(move.events, ledger);
}

/** Juno's result names a commit; its call to the requester was delivered at `now`. */
function resultLedger(commit: string) {
  const work = "pli_1123456789abcdef01234567";
  const yuna = { kind: "agent", agentId: "agt_yuna", workspaceId: "wsp_room" } as const;
  const at = now.toISOString();
  let ledger = applied(
    EMPTY_WORK_LEDGER,
    ownerWrote(EMPTY_WORK_LEDGER, {
      agent: yuna,
      itemId,
      title: "Owner",
      startsTurn: false,
      now: at,
    }),
  );
  ledger = applied(
    ledger,
    assignWork(ledger, {
      itemId: work,
      by: yuna,
      to: juno,
      parentId: itemId,
      title: "Merge it",
      doneWhen: "it is merged",
      after: [],
      now: at,
    }),
  );
  ledger = applied(
    ledger,
    finishWork(ledger, {
      itemId: work,
      by: juno,
      turnItemId: work,
      result: { commit, branch: null, verdict: null, messageDigest: null },
      now: at,
    }),
  );
  const calls = pendingWorkCalls(ledger, at).map(({ itemId: called, revision }) => ({
    type: "plan.work.called" as const,
    payload: { itemId: called, revision },
  }));
  return { ledger: foldWorkLedger(calls, ledger), work };
}

describe("work records in the owner's list (ADR-0700)", () => {
  it("asks Git only of results unchanged for a day, and says a landing wait is not on main", () => {
    const commit = "d".repeat(40);
    const { ledger, work } = resultLedger(commit);
    const nextDay = new Date(now.getTime() + 24 * 3_600_000);
    expect(staleResultCommits(ledger, now)).toEqual([]);
    expect(staleResultCommits(ledger, nextDay)).toEqual([commit]);
    const [item] = workAttentionItems({
      work: ownersWork(ledger, nextDay.toISOString(), new Set(), new Set()),
    });
    expect(item).toMatchObject({
      workItemId: work,
      reason: "waiting_too_long",
      code: "landing",
      requiresUserAction: true,
    });
    expect(item!.instruction).toMatch(/default branch has not held/);
  });

  it("names the work whose turn did not start, with why and where to write", () => {
    const work = ownersWork(ledgerWith("unknown"), now.toISOString());
    expect(workAttentionItems({ work })).toEqual([
      expect.objectContaining({
        kind: "work_for_owner",
        itemId: `work_for_owner_${itemId}`,
        reason: "not_started",
        code: "unknown",
        agentId: "agt_juno",
        workspaceId: "wsp_room",
        requiresUserAction: true,
      }),
    ]);
  });

  it("asks nothing of the owner for work that only waits for the app", () => {
    const later = new Date(now.getTime() + 11 * 60_000).toISOString();
    expect(workAttentionItems({ work: ownersWork(ledgerWith(null), later) })).toEqual([
      expect.objectContaining({
        reason: "waiting",
        requiresUserAction: false,
        state: "lervo_debt",
      }),
    ]);
  });

  it("tells the conversations of open work that are closed from those that are open", async () => {
    const { registryPath } = await host();
    const path = resolve(registryPath, "../hosted-launches.json");
    const launch = (
      workspaceId: string,
      agentId: string,
      retiredAt?: string,
    ): HostedLaunchRecord => ({
      schemaVersion: 1,
      workspaceId,
      sessionId: `session-${workspaceId}-${agentId}`,
      provider: "claude",
      projectId: "prj_1",
      branch: "lervo/fix-the-build-1a2b3c",
      conversationMode: "native",
      argumentDigest: "sha256:x",
      settingsDigest: null,
      mcpConfigDigest: null,
      preparedAt: "2026-11-24T00:00:00Z",
      agentId,
      ...(retiredAt === undefined ? {} : { retiredAt }),
    });
    await recordHostedLaunch(path, launch("wsp_open", "agt_orin"));
    await recordHostedLaunch(path, launch("wsp_closed", "agt_juno", "2026-12-02T09:14:36.831Z"));
    const open = (workspaceId: string, state = "open") => ({
      state,
      with: { kind: "agent", agentId: "agt_orin", workspaceId },
    });
    const records = derivedMap(
      new Map(
        Object.entries({
          a: open("wsp_open"),
          b: open("wsp_closed"),
          c: open("wsp_unknown"),
          d: open("wsp_ended", "done"),
        }) as unknown as [string, WorkRecord][],
      ),
      RECORD_SHAPE,
    );
    // No launch record there: this host may not run it, or no agent joined yet.
    expect([...(await closedConversations({ records } as never, path))]).toEqual(["wsp_closed"]);
  });

  it("says where open work of a closed conversation stands, and asks the owner what becomes of it", () => {
    const record = ledgerWith(null).records.get(itemId)!;
    const [item] = workAttentionItems({
      work: [{ record, reason: "conversation_closed", code: null, since: now.toISOString() }],
    });
    expect(item).toMatchObject({ reason: "conversation_closed", requiresUserAction: true });
    expect(item!.instruction).toBe(
      "Its conversation is closed, so no agent takes it up there. Tell an agent in an open conversation to take it over, or that it is dropped.",
    );
  });

  it("names every repository of the host whose records cannot be used, in each project's report", async () => {
    const { registryPath, roots } = await host("active", "broken");
    await writeFile(resolveProjectPaths(roots[1]!).eventDatabase, "not a database");
    const storage = await openProjectStorage(roots[0]!);
    try {
      const { unavailableWorkRecords } = await readWorkAttention(
        storage,
        roots[0]!,
        now,
        registryPath,
        resolve(registryPath, "../work-move.json"),
      );
      // A new repository starts on the first event format, until `lervo upgrade`.
      expect(unavailableWorkRecords).toEqual([
        { path: roots[0], reason: "inactive", code: "work_inactive" },
        { path: roots[1], reason: "unreadable", code: expect.any(String) },
      ]);
      const items = workAttentionItems({ unavailableWorkRecords });
      expect(new Set(items.map((item) => item.itemId)).size).toBe(2);
      // Lervo upgrades it itself; the owner reads why not yet, and no command.
      expect(items[0]).toMatchObject({
        kind: "work_records_unavailable",
        requiresUserAction: false,
        state: "lervo_debt",
      });
      // It has not tried, so it does not say that it could not.
      expect(items[0]!.instruction).toBe(
        `Lervo has not upgraded ${roots[0]} yet. Agents cannot give each other work there until it does. Lervo upgrades it the next time it starts.`,
      );
      const [held] = workAttentionItems({
        unavailableWorkRecords: [
          { path: roots[0]!, reason: "inactive", code: "event_writer_recovery_required" },
        ],
      });
      expect(held!.instruction).toBe(
        `Lervo could not upgrade ${roots[0]} yet: an earlier upgrade was cut off in the middle. Agents cannot give each other work there until it does. Lervo tries again each time it starts.`,
      );
      expect(items[1]).toMatchObject({ requiresUserAction: true });
      for (const { instruction } of items) expect(instruction).not.toMatch(/`|_/u);
    } finally {
      await storage.close();
    }
  });
});
