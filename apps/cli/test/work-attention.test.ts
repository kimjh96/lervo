import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan, resolveProjectPaths } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import {
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  ownersWork,
  ownerWrote,
} from "@lervo/repository-knowledge";
import { registerRepository } from "@lervo/repository-registry";
import { afterEach, describe, expect, it } from "vitest";

import { readWorkAttention } from "../src/work-attention.js";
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

describe("work records in the owner's list (ADR-0700)", () => {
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
