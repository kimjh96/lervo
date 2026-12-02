import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { openProjectStorage } from "@lervo/project-storage";
import { finishWork, ownerWrote, type WorkAgent } from "@lervo/repository-knowledge";
import { moveWork } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import { contextProjection } from "../src/agent-context-promotion.js";
import { NOTE_CHARACTERS } from "../src/conversation-note-text.js";
import { noteSummary, writeConversationNote } from "../src/conversation-notes.js";
import { learnedEntries } from "../src/core-link-agent-context.js";
import { recalledNotes } from "../src/room-context.js";
import { runCli } from "../src/main.js";
import { listAgents } from "@lervo/agent-workforce";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const WORKSPACE = `wsp_${"e".repeat(24)}`;

function io(cwd: string, stdin = "") {
  const stdout: string[] = [];
  return {
    stdout,
    io: {
      cwd,
      stdout: (message: string) => stdout.push(message),
      stderr: () => undefined,
      stdin: async () => stdin,
    },
  };
}

async function project(schemaVersion: number) {
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-conversation-note-")));
  roots.push(root);
  expect(await runCli(["init", "--root", root, "--name", "notes"], io(root).io)).toBe(0);
  const evidence = io(root);
  expect(await runCli(["event-contract", "evidence", "--root", root], evidence.io)).toBe(0);
  const activate = [
    "event-contract",
    "activate",
    "--stdin",
    "--schema-version",
    String(schemaVersion),
  ];
  const planned = io(root, evidence.stdout.join(""));
  expect(await runCli([...activate, "--root", root, "--json"], planned.io)).toBe(0);
  const { planId } = JSON.parse(planned.stdout.join("")) as { planId: string };
  expect(
    await runCli(
      [...activate, "--apply", planId, "--root", root, "--json"],
      io(root, evidence.stdout.join("")).io,
    ),
  ).toBe(0);
  const hire = async () => {
    const hired = io(root);
    expect(
      await runCli(["agent", "hire", "--role", "developer", "--write", "--json"], hired.io),
    ).toBe(0);
    return (JSON.parse(hired.stdout.join("")) as { agentId: string }).agentId;
  };
  return { root, ciel: await hire(), elio: await hire() };
}

const ITEM = `pli_${"1".repeat(24)}`;
const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

/** The owner writes to the agent, and the agent gives the result. */
async function result(root: string, agentId: string): Promise<void> {
  const agent: WorkAgent = { kind: "agent", agentId, workspaceId: WORKSPACE };
  const storage = await openProjectStorage(root);
  try {
    const made = moveWork(
      storage,
      (ledger) =>
        ownerWrote(ledger, {
          agent,
          itemId: ITEM,
          title: "The owner's message",
          startsTurn: true,
          now: at(-2),
        }),
      { now: at(-2) },
    );
    const done = moveWork(
      storage,
      (ledger) =>
        finishWork(ledger, {
          itemId: ITEM,
          by: agent,
          turnItemId: ITEM,
          result: { commit: null, branch: null, verdict: null, messageDigest: null },
          now: at(-1),
        }),
      { now: at(-1) },
    );
    expect([made.ok, done.ok]).toEqual([true, true]);
  } finally {
    await storage.close();
  }
}

describe("an agent's conversation note", () => {
  it("keeps the message whole when it fits, and cuts a long one at a word", () => {
    expect(noteSummary("  Done:\n retries  with a 2 s default. ")).toBe(
      "Done: retries with a 2 s default.",
    );
    const long = `${"word ".repeat(200)}end`;
    const cut = noteSummary(long);
    expect(cut.length).toBeLessThanOrEqual(NOTE_CHARACTERS);
    expect(cut.endsWith("word…")).toBe(true);
  });

  it("keeps only the agent's own words, never code or the words it quotes", () => {
    const message = [
      "> Elio: please use a 5 s retry default.",
      "I chose a 2 s default instead.",
      "```ts",
      "const retry = { budget: 5 };",
      "```",
      "~~~~",
      "```",
      "still code",
      "~~~~",
      "The budget stays at 5 attempts.",
    ].join("\n");
    expect(noteSummary(message)).toBe(
      "I chose a 2 s default instead. The budget stays at 5 attempts.",
    );
    expect(noteSummary("```\nonly code\n```\n> and a quote")).toBe("");
  });

  it("records the note of the agent that gave the result, which attests it", async () => {
    const { root, ciel, elio } = await project(22);
    await result(root, ciel);
    const note = {
      repositoryRoot: root,
      agentId: ciel,
      workspaceId: WORKSPACE,
      itemId: ITEM,
      text: "Done: retries with a 2 s default.",
    };
    expect(await writeConversationNote({ ...note, text: "```\nonly code\n```" })).toBe("empty");
    // Only the agent's own result attests its note.
    expect(await writeConversationNote({ ...note, agentId: elio })).toBe("unavailable");
    expect(await writeConversationNote(note)).toBe("recorded");
    // The same result attests no second note.
    expect(await writeConversationNote(note)).toBe("unavailable");
    // Ciel's next session recalls it; Elio's profile and recall never see it.
    expect(recalledNotes(await learnedEntries(root, ciel))).toEqual([
      "- Done: retries with a 2 s default.",
    ]);
    expect(await learnedEntries(root, elio)).toEqual([]);
    const reread = await openProjectStorage(root);
    try {
      const context = contextProjection(reread, await listAgents(root), ciel);
      expect(context.entries).toEqual([
        expect.objectContaining({ memoryKind: "conversation_note", layer: "work" }),
      ]);
    } finally {
      await reread.close();
    }
  });

  it("records nothing where there are no work records, or no result of the agent", async () => {
    const note = { workspaceId: WORKSPACE, itemId: ITEM, text: "Done." };
    const before = await project(21);
    expect(
      await writeConversationNote({ ...note, repositoryRoot: before.root, agentId: before.ciel }),
    ).toBe("inactive");
    const current = await project(22);
    expect(
      await writeConversationNote({ ...note, repositoryRoot: current.root, agentId: current.ciel }),
    ).toBe("unavailable");
  });
});
