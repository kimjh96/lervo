// ADR-0989: the state a compaction empties is on disk before the start hook reads anything else, so
// a hook whose process ends in a later step leaves no rule counted as delivered that the model lost.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { deliverTerminalKnowledge } from "../src/terminal-knowledge-delivery.js";
import {
  knowledgeDeliveryStateDirectory,
  readTerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";
import { pathRule, repository, sessionStart, tool } from "./knowledge-delivery-fixture.js";

/** A session that holds the path rule, and the file its state is in. */
async function heldBeforeCompaction() {
  const root = await repository();
  await sessionStart(root, "startup");
  await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
  const directory = (await knowledgeDeliveryStateDirectory(root, false))!;
  const files = readdirSync(directory)
    .map((name) => resolve(directory, name))
    .filter((path) => path.endsWith(".json") && readFileSync(path, "utf8").includes(pathRule));
  expect(files).toHaveLength(1);
  return { root, file: files[0]! };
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
 * A compaction whose first write fails, because a directory stands where the state goes. The state
 * from before the compaction is back once the store opens, when `atOpen` runs.
 */
const compactionWithFailedWrite = (
  { root, file }: { root: string; file: string },
  extra: Partial<Parameters<typeof deliverTerminalKnowledge>[0]> = {},
  atOpen: () => void = () => undefined,
) => {
  const held = readFileSync(file, "utf8");
  return compaction(root, {
    session: (current) => {
      rmSync(file);
      mkdirSync(file);
      return { ...current, delivered: {} };
    },
    opened: () => {
      rmSync(file, { recursive: true });
      writeFileSync(file, held);
      atOpen();
    },
    ...extra,
  });
};

const delivered = async (root: string) =>
  (await readTerminalKnowledgeSession(root, "claude", "session-1")).delivered;

describe("the state a compaction empties", () => {
  it("is on disk once the store opens, before any rule is read", async () => {
    const { root, file } = await heldBeforeCompaction();
    let atOpen: string | null = null;
    await compaction(root, { opened: () => (atOpen = readFileSync(file, "utf8")) });
    expect(atOpen).not.toBeNull();
    expect(atOpen).not.toContain(pathRule);
  });

  it("is written once by a delivery past its deadline, so it undoes no later hook's state", async () => {
    const { root, file } = await heldBeforeCompaction();
    const later = readFileSync(file, "utf8");
    await compaction(root, {
      answering: () => false,
      // Another hook of the session delivers the rule again while this one still runs.
      opened: () => writeFileSync(file, later),
    });
    expect((await delivered(root))[pathRule]).toBeDefined();
  });

  it("stays when a later step of the delivery fails", async () => {
    const { root } = await heldBeforeCompaction();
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
    const before = await heldBeforeCompaction();
    await compactionWithFailedWrite(before, { answering: () => false });
    expect(await delivered(before.root)).toEqual({});
  });

  it("is written beside the failure that ends a delivery whose first write failed", async () => {
    const before = await heldBeforeCompaction();
    const failure = new Error("the store's reader failed");
    await expect(
      compactionWithFailedWrite(before, {}, () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(await delivered(before.root)).toEqual({});
  });
});
