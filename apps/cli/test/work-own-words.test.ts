// pli_50ee5baf: on 12-26 Nari rested while four reviews waited for the turn that had handed them
// over, since only that turn's last message said what they were about. The real command, records,
// and work room show that a change with its own words starts its agent while that turn runs on.
import { rm } from "node:fs/promises";

import { EMPTY_WORK_LEDGER } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { OwnWords } from "../src/work-own-words.js";
import {
  EXCHANGE_CHARACTERS,
  forgetOwnWords,
  persistWorkWords,
  workWordsDirectory,
} from "../src/work-words-store.js";
import {
  caller,
  io,
  launchSession,
  sessionOf,
  useSessionFixture,
} from "./agent-session-fixture.js";
import {
  assign,
  NEXT_TERMS,
  party,
  reviewed,
  ROOT,
  setup,
  shipAfter,
  TERMS,
} from "./work-own-words-fixture.js";

useSessionFixture();

describe("a change says its own words (pli_50ee5baf)", () => {
  it("starts the rested agent with the message while the turn that handed the work over runs on", async () => {
    const at = await setup();
    const { record } = await assign(at, "--message", "Look at the empty line first.");
    const turns = await at.room.due();
    expect(
      turns.map(({ agentId }) => agentId),
      at.traces.join("\n"),
    ).toEqual([at.orin]);
    expect(turns[0]!.text).toContain("Look at the empty line first.");
    expect(turns[0]!.text).toContain(record!.itemId);
    expect(at.running.has(sessionOf(at.juno))).toBe(true);
    // The turn's last message is about its own work by then, and is kept with no record it handed.
    await at.began(turns[0]!);
    expect(await at.ended(at.juno, "The release notes are done.")).toEqual([]);
    expect((await at.words(record!.itemId)).map(({ text }) => text)).toEqual([
      "Look at the empty line first.",
    ]);
  }, 30_000);

  it("holds a change without words of its own until its turn ends, as an earlier command makes one", async () => {
    const at = await setup();
    await assign(at, "--message", "Look at the empty line first.");
    // An earlier command wrote the change and kept nothing beside it.
    await rm(workWordsDirectory(caller(at.juno)), { recursive: true });
    expect(await at.room.due()).toEqual([]);
    expect(at.traces.join("\n")).toContain("work_call_held reason=writing");
    const turns = await at.ended(at.juno, "Orin, the parser drops a line.");
    expect(turns.map(({ agentId }) => agentId)).toEqual([at.orin]);
    expect(turns[0]!.text).toContain("Orin, the parser drops a line.");
  }, 30_000);

  it("refuses each change that calls another agent and says nothing, and changes nothing", async () => {
    const at = await setup();
    const silent = async (agentId: string, ...args: string[]) => {
      const before = (await at.ledger()).records;
      const refused = await at.run(agentId, ...args);
      expect(refused).toMatchObject({ code: 1, error: { code: "work_usage" } });
      expect(refused.error!.message).toContain("--message <text>");
      expect(refused.error!.message).toContain("Nothing was changed.");
      expect([...(await at.ledger()).records.values()]).toEqual([...before.values()]);
    };
    await silent(at.juno, "assign", "--to", at.orin, ...TERMS);
    const { itemId } = (await assign(at, "--message", "Look first.")).record!;
    await silent(at.orin, "done", itemId);
    // Dropping the work readies what waits for it, which calls Orin on the next piece.
    const to = ["assign", "--to", at.orin, ...NEXT_TERMS, "--parent", ROOT, "--after", itemId];
    await silent(at.juno, ...to);
    const next = await at.run(at.juno, ...to, "--message", "Then the printer.");
    expect(next.code, next.error?.message).toBe(0);
    await silent(at.juno, "drop", itemId);
    const dropped = await at.run(at.juno, "drop", itemId, "--message", "Go on without it.");
    expect(dropped.code, dropped.error?.message).toBe(0);
    const [turn] = await at.room.due();
    expect(turn).toMatchObject({ agentId: at.orin });
    expect(turn!.text).toContain("Then the printer.");
    expect(turn!.text).toContain("Go on without it.");
    // Work of the agent's own calls nobody, so it needs no words.
    const own = await at.run(at.juno, "assign", "--to", at.juno, ...TERMS);
    expect(own.code).toBe(0);
  }, 60_000);

  it("refuses a message that says nothing or is too long", async () => {
    const at = await setup();
    const refused = async (...args: string[]) => (await assign(at, ...args)).error?.message;
    const bounds = `1 to ${EXCHANGE_CHARACTERS} characters`;
    expect(await refused("--message", "  ")).toContain(bounds);
    expect(await refused("--message", "x".repeat(EXCHANGE_CHARACTERS + 1))).toContain(bounds);
    expect((await at.ledger()).records.size).toBe(1);
  }, 60_000);

  it("says that a message reached nobody when the change calls no other agent", async () => {
    const at = await setup();
    const own = await at.run(at.juno, "assign", "--to", at.juno, ...TERMS, "--message", "Hello.");
    expect(own.code).toBe(0);
    expect(own.warnings).toEqual([
      "This change called no other agent, so --message reached nobody.",
    ]);
    expect(await at.words(own.record!.itemId)).toEqual([]);
  }, 30_000);

  it("says that the message of work already open was not sent", async () => {
    const at = await setup();
    const first = await assign(at, "--message", "Look first.");
    const again = await assign(at, "--message", "Look last.");
    expect(again.record!.itemId).toBe(first.record!.itemId);
    expect(again.warnings).toEqual([
      "This work was already open as it is, so nothing changed and --message was not sent.",
    ]);
    expect((await at.words(first.record!.itemId)).map(({ text }) => text)).toEqual(["Look first."]);
  }, 30_000);

  it("carries the message of each agent when work is handed on before its first call", async () => {
    const at = await setup();
    const { itemId } = (await assign(at, "--message", "Look at the empty line first.")).record!;
    const on = ["assign", itemId, "--to", at.haru];
    const handed = await at.run(at.orin, ...on, "--message", "I am on the release.");
    expect(handed.code, handed.error?.message).toBe(0);
    const turns = await at.room.due();
    expect(turns.map(({ agentId }) => agentId)).toEqual([at.haru]);
    expect(turns[0]!.text).toContain("From Orin");
    expect(turns[0]!.text).toContain("I am on the release.");
    expect(turns[0]!.text).toContain("Message from Juno:\nLook at the empty line first.");
  }, 30_000);

  it("keeps the result's message with the record it calls the asker on", async () => {
    const at = await setup();
    const { itemId } = (await assign(at, "--message", "Look first.")).record!;
    const [turn] = await at.room.due();
    await at.began(turn!);
    await at.ended(at.juno, "The release notes are done.");
    const done = await at.run(at.orin, "done", itemId, "--message", "The parser drops a line.");
    expect(done.code, done.error?.message).toBe(0);
    const turns = await at.room.due();
    expect(turns.map(({ agentId }) => agentId)).toEqual([at.juno]);
    expect(turns[0]!.text).toContain("The parser drops a line.");
  }, 30_000);

  it("takes back the words of a move that is decided again or was not written", async () => {
    const at = await setup();
    const { record } = await assign(at, "--message", "Look first.");
    const environment = caller(at.juno);
    const said = { by: party(at.juno), at: new Date().toISOString() };
    const words = new OwnWords(
      { message: "Second thought.", problem: undefined, answer: null, reason: null, asked: null },
      said,
      "assign",
      () => EMPTY_WORK_LEDGER,
      environment,
    );
    const moveTo = (revision: number) => ({
      ok: true as const,
      itemId: record!.itemId,
      events: [
        {
          type: "plan.work.changed" as const,
          payload: {
            record: { ...record!, revision, callRevision: revision },
            cause: "assigned" as const,
            by: party(at.juno),
          },
        },
      ],
    });
    const kept = async () =>
      (await at.words(record!.itemId)).map(({ text, revision }) => [text, revision]);
    await words.keep(moveTo(7) as unknown as Parameters<typeof words.keep>[0]);
    await words.forget();
    await words.keep(moveTo(8) as unknown as Parameters<typeof words.keep>[0]);
    expect(await kept()).toEqual([
      ["Look first.", record!.revision],
      ["Second thought.", 8],
    ]);
    await words.forget();
    expect(await kept()).toEqual([["Look first.", record!.revision]]);
    // A turn's own words are never taken back with them.
    await persistWorkWords(workWordsDirectory(environment))({
      ledger: await at.ledger(),
      agent: party(at.juno),
      itemIds: [record!.itemId],
      text: "My turn's last words.",
    });
    await words.keep(moveTo(9) as unknown as Parameters<typeof words.keep>[0]);
    await words.forget();
    expect((await kept()).map(([text]) => text)).toEqual(["Look first.", "My turn's last words."]);
  }, 30_000);
});

describe("each agent a change calls reads words of it (Bora, #2558)", () => {
  it("refuses a problem that also readies another agent's work, until a message says why", async () => {
    const { at, review, ship } = await reviewed();
    const problem = ["done", review, "--problem", "It drops a line."];
    const before = [...(await at.ledger()).records.values()];
    const refused = await at.run(at.orin, ...problem);
    expect(refused).toMatchObject({ code: 1, error: { code: "work_usage" } });
    expect(refused.error!.message).toContain(`${at.haru} on ${ship}, which --problem does not`);
    expect(refused.error!.message).toContain("--message <text>");
    expect([...(await at.ledger()).records.values()]).toEqual(before);

    const said = await at.run(at.orin, ...problem, "--message", "Ship without the empty line.");
    expect(said.code, said.error?.message).toBe(0);
    // Each record keeps the words that reach it: the reason with the review, the message with the next.
    const newest = async (itemId: string) => (await at.words(itemId)).at(-1);
    expect(await newest(review)).toMatchObject({ reason: true, text: "It drops a line." });
    expect(await newest(ship)).toMatchObject({
      message: true,
      text: "Ship without the empty line.",
    });
    const turns = (await at.room.due()).filter(({ agentId }) => agentId === at.haru);
    const called = turns.map(({ text }) => text).join("\n");
    expect(called, at.traces.join("\n")).toContain("Ship without the empty line.");
    expect(called).toContain("Ship after the verdict.");
    expect(at.traces.join("\n")).not.toContain("reason=writing");
  }, 60_000);

  it("waits for the verdict's turn when only an earlier change of the record has words", async () => {
    const { at, review, ship } = await reviewed();
    const problem = ["done", review, "--problem", "It drops a line.", "--message", "Go on."];
    expect((await at.run(at.orin, ...problem)).code).toBe(0);
    // An earlier command kept no words with the work its verdict made ready.
    const { at: when } = (await at.words(ship)).at(-1)!;
    const kept = { by: party(at.orin), at: when };
    await forgetOwnWords([ship], kept, workWordsDirectory(caller(at.orin)));
    expect((await at.words(ship)).map(({ text }) => text)).toEqual(["Ship after the verdict."]);
    for (const turn of await at.room.due()) expect(turn.text).not.toContain("Ship it");
    expect(at.traces.join("\n")).toContain(`reason=writing item=${ship}`);
    const turns = await at.ended(at.orin, "Ship it without the empty line.");
    const called = turns.map(({ text }) => text).join("\n");
    expect(called).toContain("Ship it without the empty line.");
  }, 60_000);

  it("carries an answer to the work that waits for it, and takes no message beside it", async () => {
    const at = await setup();
    const asked = await at.run(at.juno, "ask", "--to", "owner", "--title", "Publish now?");
    expect(asked.code, asked.error?.message).toBe(0);
    const question = asked.record!.itemId;
    const ship = await shipAfter(at, question);
    expect(ship.code, ship.error?.message).toBe(0);
    const hired = io(at.root);
    await runAgentCommand(["hire", "--role", "product-owner", "--write", "--json"], hired.value);
    const { agentId: delegate } = JSON.parse(hired.stdout.join("")) as { agentId: string };
    await launchSession(delegate);
    const answer = ["return", question, "--answer", "Publish after the fix."];
    const both = await at.run(delegate, ...answer, "--message", "Also this.");
    expect(both.error?.message).toContain("--answer reaches everyone this change calls");
    expect((await at.run(delegate, ...answer)).code).toBe(0);
    const turn = (await at.room.due()).find(({ agentId }) => agentId === at.haru);
    expect(turn?.text, at.traces.join("\n")).toContain("Publish after the fix.");
  }, 60_000);

  it("refuses a message beside a reason that reaches everyone it calls", async () => {
    const at = await setup();
    const { itemId } = (await assign(at, "--message", "Look first.")).record!;
    const done = await at.run(at.orin, "done", itemId, "--message", "It is fine.");
    expect(done.code, done.error?.message).toBe(0);
    const back = ["return", itemId, "--reason", "The empty line is still dropped."];
    const both = await at.run(at.juno, ...back, "--message", "Also this.");
    expect(both.error?.message).toContain("--reason reaches everyone this change calls");
    expect((await at.run(at.juno, ...back)).code).toBe(0);
  }, 60_000);
});
