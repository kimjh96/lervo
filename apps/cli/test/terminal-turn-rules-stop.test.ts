import { rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { observeTerminalKnowledgeDeliveries } from "../src/terminal-knowledge-observation.js";
import {
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  readTerminalKnowledgeSession,
  writeTerminalKnowledgeSession,
  type TerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";
import { endTurnRuleChecksAtStop } from "../src/terminal-turn-rules-stop.js";
import { promptKnowledge } from "../src/terminal-session-knowledge.js";
import {
  afterFixtureCommit,
  commitFile,
  pathRule,
  repository,
  sessionStart,
  sideCheckout,
  storeEvents,
  tool,
} from "./knowledge-delivery-fixture.js";

const since = new Date(Date.now() - 1_000).toISOString();

/** A repository whose session ran a command that may have written, then the turn's end. */
async function unproven(fields: Partial<TerminalKnowledgeSession> = {}) {
  const root = await repository(23);
  await writeTerminalKnowledgeSession(
    root,
    "claude",
    "session-1",
    {
      ...EMPTY_TERMINAL_KNOWLEDGE_SESSION,
      preToolHookObservedAt: since,
      unprovenWrites: { since },
      ...fields,
    },
    new Date(),
  );
  return root;
}

async function checksAfterStop(root: string) {
  await endTurnRuleChecksAtStop({
    workingDirectory: root,
    provider: "claude",
    providerSessionId: "session-1",
    now: new Date(),
  });
  await observeTerminalKnowledgeDeliveries(root, new Date());
  return storeEvents(root, "knowledge.turn.rules_checked");
}

const session = (root: string) => readTerminalKnowledgeSession(root, "claude", "session-1");

describe("the files a turn's shell commands wrote, counted at its Stop (ADR-0886)", () => {
  it("checks a file no tool call accounted for against what the session holds", async () => {
    const root = await unproven();
    await writeFile(resolve(root, "apps/a.ts"), "export const a = 1;\n");
    const [checked] = await checksAfterStop(root);
    expect(checked).toMatchObject({
      endedBy: "stop",
      uncheckedWrites: 0,
      missingRules: [{ itemId: pathRule, reason: "not_received" }],
    });
    expect(checked!.writtenPaths).toBeGreaterThanOrEqual(1);
    expect((await session(root)).unprovenWrites).toBeUndefined();
  });

  it("checks a file the turn's last command committed in another checkout (ADR-0936)", async () => {
    const root = await repository(23);
    const side = await sideCheckout(root);
    await afterFixtureCommit();
    const from = new Date().toISOString();
    const leave = (directories: string[]) =>
      writeTerminalKnowledgeSession(
        root,
        "claude",
        "session-1",
        {
          ...EMPTY_TERMINAL_KNOWLEDGE_SESSION,
          preToolHookObservedAt: since,
          committedElsewhere: { since: from, directories },
        },
        new Date(),
      );
    // Only the shell knows where a relative directory is, so none is kept.
    await leave([side, "apps"]);
    expect((await session(root)).committedElsewhere?.directories).toEqual([side]);
    await commitFile(side, "apps/side.ts", "export const s = 1;\n");
    const [checked] = await checksAfterStop(root);
    expect(checked).toMatchObject({
      writtenPaths: 1,
      uncheckedWrites: 0,
      missingRules: [{ itemId: pathRule, reason: "not_received" }],
    });
    expect((await session(root)).committedElsewhere).toBeUndefined();
    // A checkout that is gone by then is one unchecked write, never none.
    await leave([`${side}-gone`]);
    expect((await checksAfterStop(root)).at(-1)).toMatchObject({ uncheckedWrites: 1 });
    // Beside one that is there, it hides nothing found there.
    await leave([`${side}-gone`, side]);
    expect((await checksAfterStop(root)).at(-1)).toMatchObject({
      writtenPaths: 1,
      uncheckedWrites: 1,
      missingRules: [{ itemId: pathRule, reason: "not_received" }],
    });
  });

  it("counts a look that failed beside what the other look found (ADR-0936)", async () => {
    const root = await unproven();
    const side = await sideCheckout(root);
    await afterFixtureCommit();
    await writeTerminalKnowledgeSession(
      root,
      "claude",
      "session-1",
      {
        ...(await session(root)),
        committedElsewhere: { since: new Date().toISOString(), directories: [side] },
      },
      new Date(),
    );
    await commitFile(side, "apps/side.ts", "export const s = 1;\n");
    // The session's own checkout has an index Git refuses; the other checkout has its own.
    await writeFile(resolve(root, ".git/index"), "not an index");
    expect(await checksAfterStop(root)).toEqual([
      expect.objectContaining({
        writtenPaths: 1,
        uncheckedWrites: 1,
        missingRules: [{ itemId: pathRule, reason: "not_received" }],
      }),
    ]);
  });

  it("checks a file the turn's commands already committed (Nari, pli_962feadd)", async () => {
    const root = await unproven();
    await afterFixtureCommit();
    await writeTerminalKnowledgeSession(
      root,
      "claude",
      "session-1",
      {
        ...(await session(root)),
        unprovenWrites: { since: new Date().toISOString() },
      },
      new Date(),
    );
    await commitFile(root, "apps/committed.ts", "export const c = 1;\n");
    const [checked] = await checksAfterStop(root);
    expect(checked).toMatchObject({
      writtenPaths: 1,
      uncheckedWrites: 0,
      missingRules: [{ itemId: pathRule, reason: "not_received" }],
    });
  });

  it.each([
    { written: "before", minutesAfter: 5, missing: [] },
    {
      written: "after",
      minutesAfter: -5,
      missing: [{ itemId: pathRule, reason: "not_received" }],
    },
  ])(
    "checks a file written $written the context was emptied against what was held then (ADR-0908)",
    async ({ minutesAfter, missing }) => {
      const root = await unproven();
      await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
      const { delivered } = await session(root);
      expect(Object.keys(delivered)).toContain(pathRule);
      await writeTerminalKnowledgeSession(
        root,
        "claude",
        "session-1",
        {
          ...(await session(root)),
          delivered: {},
          unprovenWrites: { since },
          heldBefore: [
            {
              until: new Date(Date.now() + minutesAfter * 60_000).toISOString(),
              rules: { [pathRule]: delivered[pathRule]! },
            },
          ],
        },
        new Date(),
      );
      await writeFile(resolve(root, "apps/a.ts"), "export const a = 1;\n");
      const [checked] = await checksAfterStop(root);
      expect(checked!.missingRules).toEqual(missing);
      expect((await session(root)).heldBefore).toBeUndefined();
    },
  );

  it("checks a file the first call after an emptying finds against what was held before it (ADR-0908)", async () => {
    const root = await unproven();
    await afterFixtureCommit();
    await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    await writeTerminalKnowledgeSession(
      root,
      "claude",
      "session-1",
      {
        ...(await session(root)),
        unprovenWrites: { since: new Date().toISOString() },
      },
      new Date(),
    );
    await commitFile(root, "apps/committed.ts", "export const c = 1;\n");
    await sessionStart(root, "compact");
    await tool(root, "Read", { file_path: resolve(root, "README.md") });
    // The call accounted for the file, so the Stop has none left to look for.
    expect((await session(root)).unprovenWrites).toBeUndefined();
    const [checked] = await checksAfterStop(root);
    expect(checked).toMatchObject({ writtenPaths: 1, uncheckedWrites: 0, missingRules: [] });
  });

  it("counts one unchecked write, never none, when the checkout cannot be read", async () => {
    const root = await unproven();
    // The index is no index, so Git refuses to read the work tree while the repository still resolves.
    await writeFile(resolve(root, ".git/index"), "not an index");
    expect(await checksAfterStop(root)).toEqual([
      expect.objectContaining({ uncheckedWrites: 1, writtenPaths: 0 }),
    ]);
  });

  it("counts nothing for a turn whose commands were all accounted for", async () => {
    const root = await unproven();
    const { unprovenWrites: _none, ...kept } = await session(root);
    await rm(resolve(root, "apps/a.ts"));
    await writeTerminalKnowledgeSession(root, "claude", "session-1", kept, new Date());
    expect(await checksAfterStop(root)).toEqual([]);
  });

  it.each([
    { unprovenWrites: { since, lookedAt: since } },
    { committedElsewhere: { since, directories: ["/side"] } },
  ])("counts an unchecked write at the next prompt when no Stop ran: %o", async (left) => {
    const root = await unproven();
    const { unprovenWrites: _replaced, ...kept } = await session(root);
    await writeTerminalKnowledgeSession(
      root,
      "claude",
      "session-1",
      { ...kept, ...left },
      new Date(),
    );
    expect(await session(root)).toEqual({ ...kept, ...left });
    await promptKnowledge({
      characterLimit: async () => null,
      evidenceRoot: root,
      executionRoot: root,
      provider: "claude",
      providerSessionId: "session-1",
      agentId: null,
      deadline: performance.now() + 5_000,
      now: new Date(),
    });
    const ended = await session(root);
    expect([ended.unprovenWrites, ended.committedElsewhere]).toEqual([undefined, undefined]);
    await observeTerminalKnowledgeDeliveries(root, new Date());
    expect(await storeEvents(root, "knowledge.turn.rules_checked")).toEqual([
      expect.objectContaining({ endedBy: "next_prompt", uncheckedWrites: 1 }),
    ]);
  });
});
