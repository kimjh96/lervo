// ADR-0960: the holder of the knowledge cycle slot by name, in the status and in attention.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { acquireFullCycleAdmission } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import {
  knowledgeCycleSlotAttentionItems,
  knowledgeCycleSlotSummary,
  readKnowledgeCycleSlot,
  type KnowledgeCycleSlot,
} from "../src/knowledge-cycle-slot.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true })));
});

const held: Extract<KnowledgeCycleSlot, { status: "held" }> = {
  status: "held",
  repository: "holder",
  registryUnreadable: null,
  heldSince: "2026-12-25T00:37:16.000Z",
  step: "owner_turns/rule_report",
  stepSince: "2026-12-25T01:00:00.000Z",
  waiting: 7,
  waitingSince: "2026-12-25T00:38:00.000Z",
  pastBound: false,
  silent: [],
};

describe("the knowledge cycle slot (ADR-0960)", () => {
  it("names the holder from the registry, and says with its code when the registry does not read", async () => {
    const directory = await mkdtemp(join(tmpdir(), "lervo-cycle-slot-"));
    directories.push(directory);
    const registryPath = join(directory, "repositories.json");
    await writeFile(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        kind: "lervo_repository_registry",
        repositories: [
          {
            projectId: "prj_0123456789abcdef",
            name: "holder",
            repositoryRoot: "/repo/holder",
            manifestSha256: `sha256:${"a".repeat(64)}`,
            registeredAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      }),
      { mode: 0o600 },
    );
    const admission = await acquireFullCycleAdmission({
      repositoryRoot: "/repo/holder",
      signal: new AbortController().signal,
      directory,
    });
    try {
      await admission.recordStep({
        name: "convergence/discover",
        since: Date.parse("2026-12-25T01:00:00.000Z"),
      });
      expect(await readKnowledgeCycleSlot(new Date(), { directory, registryPath })).toMatchObject({
        status: "held",
        repository: "holder",
        registryUnreadable: null,
        step: "convergence/discover",
        stepSince: "2026-12-25T01:00:00.000Z",
        waiting: 0,
        waitingSince: null,
      });
      await writeFile(registryPath, "{");
      expect(await readKnowledgeCycleSlot(new Date(), { directory, registryPath })).toMatchObject({
        status: "held",
        repository: null,
        registryUnreadable: "repository_registry_invalid",
        step: "convergence/discover",
      });
      await rm(registryPath);
      expect(await readKnowledgeCycleSlot(new Date(), { directory, registryPath })).toMatchObject({
        repository: null,
        registryUnreadable: null,
      });
    } finally {
      await admission.release();
    }
  });

  it("names a free slot nobody takes and the process that does not ask for it (ADR-1179)", async () => {
    const directory = await mkdtemp(join(tmpdir(), "lervo-cycle-slot-"));
    directories.push(directory);
    const registryPath = join(directory, "repositories.json");
    const leave = new AbortController();
    const holder = await acquireFullCycleAdmission({
      repositoryRoot: "/repo/holder",
      signal: leave.signal,
      directory,
    });
    const waiting = new Promise<void>((settle) => {
      void acquireFullCycleAdmission({
        repositoryRoot: "/repo/waiter",
        signal: leave.signal,
        directory,
        onWait: settle,
      }).catch(() => undefined);
    });
    await waiting;
    const later = new Date(Date.now() + 3 * 60_000);
    const freeSince = Date.now() + 1;
    // The slot comes free without a word to the waiter, as when no wake gets to it.
    const database = new DatabaseSync(join(directory, "full-cycle-admission.sqlite"));
    database.exec("DELETE FROM holder");
    database.prepare("INSERT INTO slot_free VALUES(1,?)").run(freeSince);
    database.close();
    const slot = await readKnowledgeCycleSlot(later, { directory, registryPath });
    expect(slot).toMatchObject({
      status: "untaken",
      registryUnreadable: null,
      freeSince: new Date(freeSince).toISOString(),
      waiting: 1,
      silent: [{ repository: null, pid: process.pid }],
    });
    expect(knowledgeCycleSlotAttentionItems(slot)).toEqual([]);
    leave.abort();
    await holder.release();
  });

  it("adds an item only while something waits", () => {
    expect(knowledgeCycleSlotAttentionItems(null)).toEqual([]);
    expect(knowledgeCycleSlotAttentionItems({ status: "free" })).toEqual([]);
    expect(knowledgeCycleSlotAttentionItems({ ...held, waiting: 0, waitingSince: null })).toEqual(
      [],
    );
    expect(knowledgeCycleSlotAttentionItems(held)).toMatchObject([
      {
        kind: "knowledge_cycle_slot",
        state: "informational",
        requiresUserAction: false,
        blocking: false,
        repository: "holder",
        registryUnreadable: null,
        heldSince: held.heldSince,
        step: held.step,
        stepSince: held.stepSince,
        waiting: 7,
        waitingSince: held.waitingSince,
        pastBound: false,
      },
    ]);
  });

  it("says in one line who holds it, doing what, and what is not known", () => {
    const [item] = knowledgeCycleSlotAttentionItems(held);
    if (item?.kind !== "knowledge_cycle_slot") throw new Error("no item");
    expect(knowledgeCycleSlotSummary(item)).toBe(
      "holder holds it since 2026-12-25T00:37:16.000Z · owner_turns/rule_report since 2026-12-25T01:00:00.000Z · 7 waiting since 2026-12-25T00:38:00.000Z",
    );
    expect(
      knowledgeCycleSlotSummary({ ...item, repository: null, step: null, stepSince: null }),
    ).toBe(
      "a repository this host does not name holds it since 2026-12-25T00:37:16.000Z · step unknown · 7 waiting since 2026-12-25T00:38:00.000Z",
    );
    expect(knowledgeCycleSlotSummary({ ...item, stepSince: null })).toBe(
      "holder holds it since 2026-12-25T00:37:16.000Z · owner_turns/rule_report since unknown · 7 waiting since 2026-12-25T00:38:00.000Z",
    );
  });

  it("says that a hold is past its bound (ADR-0982)", () => {
    const [item] = knowledgeCycleSlotAttentionItems({ ...held, pastBound: true });
    if (item?.kind !== "knowledge_cycle_slot") throw new Error("no item");
    expect(knowledgeCycleSlotSummary(item)).toMatch(
      /^holder holds it since 2026-12-25T00:37:16\.000Z, past its bound · /u,
    );
  });

  it("says that the registry was not read, never that it does not name the holder", () => {
    const [item] = knowledgeCycleSlotAttentionItems({
      ...held,
      repository: null,
      registryUnreadable: "repository_registry_invalid",
    });
    if (item?.kind !== "knowledge_cycle_slot") throw new Error("no item");
    expect(knowledgeCycleSlotSummary(item)).toMatch(
      /^a repository Lervo could not name \(repository_registry_invalid\) holds it since /u,
    );
  });

  it("reports a slot it could not read as unknown, never as free", () => {
    expect(
      knowledgeCycleSlotAttentionItems({ status: "unreadable", code: "ERR_SQLITE_ERROR" }),
    ).toMatchObject([{ kind: "knowledge_cycle_slot_unreadable", code: "ERR_SQLITE_ERROR" }]);
  });
});
