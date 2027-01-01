// ADR-0989: the state a compaction empties is on disk before the start hook reads anything else, so
// a hook whose process ends in a later step leaves no rule counted as delivered that the model lost.
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { deliverTerminalKnowledge } from "../src/terminal-knowledge-delivery.js";
import { readTerminalKnowledgeSession } from "../src/terminal-knowledge-session.js";
import { pathRule, repository, sessionStart, tool } from "./knowledge-delivery-fixture.js";
import {
  allowSessionWrites,
  refuseSessionWrites,
  SESSION_RECORDS,
  sessionRows,
  setSessionContent,
} from "./session-record-fixture.js";

const { deliveryStates } = SESSION_RECORDS;
const stored = (root: string) => sessionRows(root, deliveryStates)[0]!.content;

/** A session that holds the path rule, stored in the one row there is. */
async function heldBeforeCompaction() {
  const root = await repository();
  await sessionStart(root, "startup");
  await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
  expect(sessionRows(root, deliveryStates)).toEqual([
    expect.objectContaining({ content: expect.stringContaining(pathRule) }),
  ]);
  return root;
}

const compaction = (root: string, extra: Partial<Parameters<typeof deliverTerminalKnowledge>[0]>) =>
  deliverTerminalKnowledge({
    evidenceRoot: root,
    executionRoot: root,
    provider: "claude",
    providerSessionId: "session-1",
    calls: [{ kind: "session_start" }],
    characterLimit: 4000,
    occasion: "compact",
    agentId: null,
    deadlineMs: Number.POSITIVE_INFINITY,
    now: new Date(),
    environment: {},
    session: (current) => ({ ...current, delivered: {} }),
    ...extra,
  });

/**
 * A compaction whose first write fails. The state from before the compaction is still there once the
 * store opens, when writes work again and `atOpen` runs.
 */
const compactionWithFailedWrite = (
  root: string,
  extra: Partial<Parameters<typeof deliverTerminalKnowledge>[0]> = {},
  atOpen: () => void = () => undefined,
) =>
  compaction(root, {
    session: (current) => {
      refuseSessionWrites(root, deliveryStates);
      return { ...current, delivered: {} };
    },
    opened: () => {
      allowSessionWrites(root, deliveryStates);
      expect(stored(root)).toContain(pathRule);
      atOpen();
    },
    ...extra,
  });

const delivered = async (root: string) =>
  (await readTerminalKnowledgeSession(root, "claude", "session-1")).delivered;

describe("the state a compaction empties", () => {
  it("is on disk once the store opens, before any rule is read", async () => {
    const root = await heldBeforeCompaction();
    let atOpen: string | null = null;
    await compaction(root, { opened: () => (atOpen = stored(root)) });
    expect(atOpen).not.toBeNull();
    expect(atOpen).not.toContain(pathRule);
  });

  it("is written once by a delivery past its deadline, so it undoes no later hook's state", async () => {
    const root = await heldBeforeCompaction();
    const later = stored(root);
    await compaction(root, {
      answering: () => false,
      // Another hook of the session delivers the rule again while this one still runs.
      opened: () => setSessionContent(root, deliveryStates, later),
    });
    expect((await delivered(root))[pathRule]).toBeDefined();
  });

  it("stays when a later step of the delivery fails", async () => {
    const root = await heldBeforeCompaction();
    const failure = new Error("the store's reader failed");
    await expect(
      compaction(root, {
        opened: () => {
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
    expect(await delivered(root)).toEqual({});
  });

  it("is written at the end by a delivery past its deadline whose first write failed", async () => {
    const root = await heldBeforeCompaction();
    await compactionWithFailedWrite(root, { answering: () => false });
    expect(await delivered(root)).toEqual({});
  });

  it("is written beside the failure that ends a delivery whose first write failed", async () => {
    const root = await heldBeforeCompaction();
    const failure = new Error("the store's reader failed");
    await expect(
      compactionWithFailedWrite(root, {}, () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(await delivered(root)).toEqual({});
  });
});
