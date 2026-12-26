import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { openProjectStorage } from "@lervo/project-storage";
import { ownerWrote, sha256, type WorkRecord } from "@lervo/repository-knowledge";
import {
  enqueueInstructionCapture,
  moveWork,
  readWorkLedger,
} from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { runWorkCommand } from "../src/work-command.js";
import {
  caller,
  CONVERSATION,
  io,
  repository,
  sessionOf,
  useSessionFixture,
} from "./agent-session-fixture.js";

useSessionFixture();

// ADR-0992: new work names the owner's message it comes from, or that it can name none.
const item = (digit: string) => `pli_${digit.repeat(24)}`;
const message = (digit: string) => `msg_${digit.repeat(24)}`;
const TURNS = ".lervo/state/knowledge/instruction-capture/owner-turns";

interface Answer {
  readonly code: number;
  readonly record?: WorkRecord;
  readonly error?: { readonly code: string; readonly message: string };
}

async function setup() {
  const { root, juno, orin } = await repository(30);
  const ledger = async () => {
    const storage = await openProjectStorage(root);
    try {
      return readWorkLedger(storage);
    } finally {
      await storage.close();
    }
  };
  /** The owner's message starts the agent's turn, on a record of its own. */
  const owner = async (agentId: string, digit: string) => {
    const storage = await openProjectStorage(root);
    const now = new Date().toISOString();
    try {
      moveWork(
        storage,
        (records) =>
          ownerWrote(records, {
            agent: { kind: "agent", agentId, workspaceId: CONVERSATION },
            itemId: item(digit),
            title: "The owner's message",
            startsTurn: true,
            now,
          }),
        { now, providerSessionDigest: sha256(`claude\0${sessionOf(agentId)}`) },
      );
    } finally {
      await storage.close();
    }
  };
  /** The kept words of a message the owner wrote to the agent. */
  const said = (agentId: string, digit: string, words: string) =>
    enqueueInstructionCapture({
      repositoryRoot: root,
      source: "conversation",
      provider: "claude",
      ownerTurn: words,
      precedingAgentTurn: null,
      now: new Date(),
      messageId: message(digit),
      addressedAgentId: agentId,
    });
  const run = async (agentId: string, ...args: string[]): Promise<Answer> => {
    const session = io(root);
    const code = await runWorkCommand([...args, "--json"], session.value, caller(agentId));
    return { code, ...(JSON.parse(session.stdout.join("")) as object) };
  };
  const assign = (title: string, ...extra: string[]) =>
    run(juno, "assign", "--to", orin, "--title", title, "--done-when", "It is done", ...extra);
  return { root, juno, orin, ledger, owner, said, run, assign };
}

describe("the owner's message new work names", () => {
  it("is asked for, with the messages near the work, and nothing is given without it", async () => {
    const at = await setup();
    await at.owner(at.juno, "1");
    await at.said(at.juno, "2", "Fix the parser first.\nThen the lexer.");
    await at.said(at.orin, "3", "Orin, only yours.");
    const refused = await at.assign("Fix the parser");
    expect(refused).toMatchObject({ code: 1, error: { code: "work_origin_needed" } });
    const text = refused.error!.message;
    expect(text).toMatch(
      new RegExp(`- ${message("2")} \\(\\S+, to you\\): Fix the parser first\\. Then the lexer\\.`),
    );
    expect(text).toContain(
      `- ${message("1")} (what ${item("1")} comes from): its words are not kept`,
    );
    expect(text).not.toContain(message("3"));
    expect((await at.ledger()).records.size).toBe(1);
  });

  it("is the named one, not the turn's nor the parent's", async () => {
    const at = await setup();
    await at.owner(at.juno, "1");
    await at.said(at.juno, "2", "Fix the parser first.");
    const given = await at.assign("Fix it", "--parent", item("1"), "--from", message("2"));
    expect(given.record).toMatchObject({ parentId: item("1"), origin: item("2") });
  });

  it("may be one whose words are no longer kept, when the owner's record or a near one names it", async () => {
    const at = await setup();
    await at.owner(at.juno, "1");
    const given = await at.assign("Fix it", "--from", message("1"));
    expect(given.record).toMatchObject({ origin: item("1") });
  });

  it("is absent with none, whatever the turn and the parent come from", async () => {
    const at = await setup();
    await at.owner(at.juno, "1");
    const given = await at.assign("Fix it", "--parent", item("1"), "--from", "none");
    expect(given.code).toBe(0);
    expect(given.record!.origin).toBeUndefined();
  });

  it("is refused when neither a record nor the kept words know it", async () => {
    const at = await setup();
    await at.owner(at.juno, "1");
    const refused = await at.assign("Fix it", "--from", message("9"));
    expect(refused).toMatchObject({ code: 1, error: { code: "work_origin_unknown" } });
    expect((await at.ledger()).records.size).toBe(1);
  });

  it("is unread, not unknown, when the kept words did not read, and the list says so", async () => {
    const at = await setup();
    await at.owner(at.juno, "1");
    await rm(join(at.root, TURNS), { recursive: true, force: true });
    await mkdir(join(at.root, TURNS, ".."), { recursive: true });
    await writeFile(join(at.root, TURNS), "not a directory");
    expect(await at.assign("Fix it", "--from", message("9"))).toMatchObject({
      error: { code: "work_origin_unread" },
    });
    const refused = await at.assign("Fix it");
    expect(refused.error).toMatchObject({ code: "work_origin_needed" });
    expect(refused.error!.message).toContain("owner_words_unreadable");
    expect((await at.ledger()).records.size).toBe(1);
  });

  it("is refused where it is no message's ID, and on a hand-over, which keeps the record's", async () => {
    const at = await setup();
    await at.owner(at.juno, "1");
    expect(await at.assign("Fix it", "--from", item("1"))).toMatchObject({
      error: { code: "work_usage" },
    });
    const given = await at.assign("Fix it", "--from", message("1"));
    const id = given.record!.itemId;
    expect(
      await at.run(at.juno, "assign", id, "--to", at.orin, "--from", message("1")),
    ).toMatchObject({ error: { code: "work_usage" } });
  });

  it("must be the same when the same work is given again", async () => {
    const at = await setup();
    await at.owner(at.juno, "1");
    const given = await at.assign("Fix it", "--from", message("1"));
    expect((await at.assign("Fix it", "--from", message("1"))).record!.itemId).toBe(
      given.record!.itemId,
    );
    expect(await at.assign("Fix it", "--from", "none")).toMatchObject({
      error: { code: "work_open_other_origin" },
    });
  });
});
