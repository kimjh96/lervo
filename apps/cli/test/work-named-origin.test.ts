import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { openProjectStorage } from "@lervo/project-storage";
import { assignWork, ownerWrote, sha256, type WorkRecord } from "@lervo/repository-knowledge";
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
import { withLearned } from "./work-learned-fixture.js";
import { KEPT_MESSAGES, noneShown } from "./work-origin-fixture.js";

useSessionFixture();

// ADR-0993: new work names the owner's message it comes from, or that it can name none.
const item = (digit: string) => `pli_${digit.repeat(24)}`;
const message = (digit: string) => `msg_${digit.repeat(24)}`;

interface Answer {
  readonly code: number;
  readonly record?: WorkRecord;
  readonly warnings?: readonly string[];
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
  // The kept words are ordered by their time, so no two messages may share a millisecond.
  let saidAt = Date.now();
  /**
   * The kept words of a message the owner wrote to the agent, now or that many seconds ago. Without
   * an agent they name none, as those kept before ADR-0882.
   */
  const said = (agentId: string | undefined, digit: string, words: string, secondsAgo = 0) =>
    enqueueInstructionCapture({
      repositoryRoot: root,
      source: "conversation",
      provider: "claude",
      ownerTurn: words,
      precedingAgentTurn: null,
      now: new Date((saidAt += 1)),
      saidAt: new Date(saidAt - secondsAgo * 1_000),
      messageId: message(digit),
      ...(agentId === undefined ? {} : { addressedAgentId: agentId }),
    });
  const run = async (agentId: string, ...args: string[]): Promise<Answer> => {
    const session = io(root);
    const code = await runWorkCommand(
      [...withLearned(args), "--json"],
      session.value,
      caller(agentId),
    );
    return { code, ...(JSON.parse(session.stdout.join("")) as object) };
  };
  const assign = (title: string, ...extra: string[]) =>
    run(juno, "assign", "--to", orin, "--title", title, "--done-when", "It is done", ...extra);
  /** The words the owner's messages are kept in cannot be listed. */
  const wordsUnreadable = async () => {
    await rm(join(root, KEPT_MESSAGES), { recursive: true, force: true });
    await mkdir(join(root, KEPT_MESSAGES, ".."), { recursive: true });
    await writeFile(join(root, KEPT_MESSAGES), "not a directory");
  };
  return { root, juno, orin, ledger, owner, said, run, assign, wordsUnreadable };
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

  it("may be one only a record near the work names, and no other record's number", async () => {
    const at = await setup();
    await at.owner(at.juno, "1");
    // Work that names a kept message keeps that name after its words are gone.
    await at.said(at.juno, "2", "Fix the parser first.");
    const parent = (await at.assign("The parser", "--from", message("2"))).record!.itemId;
    const giveStep = (from: string) =>
      at.run(
        at.orin,
        ...["assign", "--to", at.orin, "--title", "The step", "--done-when", "It is done"],
        ...["--parent", parent, "--from", from],
      );
    const step = (await giveStep(noneShown((await giveStep("none")).error!.message)!)).record!;
    expect(step.origin).toBeUndefined();
    await rm(join(at.root, KEPT_MESSAGES), { recursive: true, force: true });
    const near = await at.assign("Test it", "--after", parent, "--from", message("2"));
    expect(near.record).toMatchObject({ origin: item("2") });
    // A record that names none leads to the one above it that does.
    const below = await at.assign("Test the step", "--after", step.itemId, "--from", message("2"));
    expect(below.record).toMatchObject({ origin: item("2") });
    expect(await at.assign("Elsewhere", "--from", message("2"))).toMatchObject({
      error: { code: "work_origin_unknown" },
    });
    // The number of work an agent gave is no message of the owner's.
    const agents = parent.replace("pli_", "msg_");
    expect(await at.assign("Elsewhere", "--from", agents)).toMatchObject({
      error: { code: "work_origin_unknown" },
    });
  });

  it("is offered from the 5 newest messages", async () => {
    const at = await setup();
    await at.owner(at.juno, "a");
    for (const digit of ["1", "2", "3", "4", "5", "6"])
      await at.said(at.juno, digit, `Words ${digit}.`);
    const text = (await at.assign("Fix it")).error!.message;
    expect(text.match(/Words \d\./gu)).toEqual([6, 5, 4, 3, 2].map((digit) => `Words ${digit}.`));
  });

  it("is refused when neither a record nor the kept words know it", async () => {
    const at = await setup();
    await at.owner(at.juno, "1");
    await at.said(at.juno, "2", "Fix the parser first.");
    const refused = await at.assign("Fix it", "--from", message("9"));
    expect(refused).toMatchObject({ code: 1, error: { code: "work_origin_unknown" } });
    expect((await at.ledger()).records.size).toBe(1);
    // It shows the messages, so the none it names is taken as it stands.
    expect(refused.error!.message).toContain("Fix the parser first.");
    const none = noneShown(refused.error!.message)!;
    expect((await at.assign("Fix it", "--from", none)).code).toBe(0);
  });

  it("is unread, not unknown, when the kept words did not read, and the list says so", async () => {
    const at = await setup();
    await at.owner(at.juno, "1");
    await at.wordsUnreadable();
    const unread = await at.assign("Fix it", "--from", message("9"));
    expect(unread).toMatchObject({ error: { code: "work_origin_unread" } });
    const refused = await at.assign("Fix it");
    expect(noneShown(unread.error!.message)).toBe(noneShown(refused.error!.message));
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
    const none = noneShown((await at.assign("Fix it", "--from", "none")).error!.message)!;
    expect(await at.assign("Fix it", "--from", none)).toMatchObject({
      error: { code: "work_open_other_origin" },
    });
  });
});

// ADR-1057: none is an answer about messages the agent was shown.
describe("none, for work that names no message of the owner's", () => {
  it("is refused with the messages near the work, and taken with the value they were shown with", async () => {
    const at = await setup();
    await at.owner(at.juno, "1");
    await at.said(at.juno, "2", "Fix the parser first.");
    const refused = await at.assign("Fix it", "--parent", item("1"), "--from", "none");
    expect(refused).toMatchObject({ code: 1, error: { code: "work_origin_unseen" } });
    expect(refused.error!.message).toContain(`${message("2")} (`);
    expect(refused.error!.message).toContain("Fix the parser first.");
    expect(refused.error!.message).toContain(`${message("1")} (what ${item("1")} comes from)`);
    expect((await at.ledger()).records.size).toBe(1);
    const none = noneShown(refused.error!.message)!;
    const given = await at.assign("Fix it", "--parent", item("1"), "--from", none);
    expect(given.code).toBe(0);
    expect(given.record!.origin).toBeUndefined();
    expect(given.warnings ?? []).toEqual([]);
  });

  it("has the same value where --from is missing, so the agent is refused once", async () => {
    const at = await setup();
    await at.said(at.juno, "2", "Fix the parser first.");
    const none = noneShown((await at.assign("Fix it")).error!.message)!;
    expect((await at.assign("Fix it", "--from", none)).code).toBe(0);
  });

  it("is refused again when a message came since, and with a value nothing was shown with", async () => {
    const at = await setup();
    await at.said(at.juno, "2", "Fix the parser first.");
    const before = noneShown((await at.assign("Fix it")).error!.message)!;
    await at.said(at.juno, "3", "And the lexer.");
    const refused = await at.assign("Fix it", "--from", before);
    expect(refused).toMatchObject({ error: { code: "work_origin_unseen" } });
    expect(refused.error!.message).toContain("And the lexer.");
    expect(noneShown(refused.error!.message)).not.toBe(before);
    expect(await at.assign("Fix it", "--from", "none:00000000")).toMatchObject({
      error: { code: "work_origin_unseen" },
    });
    expect(await at.assign("Fix it", "--from", "none:seen")).toMatchObject({
      error: { code: "work_usage" },
    });
    expect((await at.ledger()).records.size).toBe(0);
  });

  it("is refused with the value shown for other work, although the list is the same (ADR-1141)", async () => {
    const at = await setup();
    await at.said(at.juno, "2", "Fix the parser first.");
    const first = noneShown((await at.assign("Fix it")).error!.message)!;
    expect((await at.assign("Fix it", "--from", first)).code).toBe(0);
    const refused = await at.assign("Fix the parser", "--from", first);
    expect(refused).toMatchObject({ error: { code: "work_origin_unseen" } });
    expect(refused.error!.message).toContain("Fix the parser first.");
    expect((await at.ledger()).records.size).toBe(1);
    const second = noneShown(refused.error!.message)!;
    expect((await at.assign("Fix the parser", "--from", second)).code).toBe(0);
  });

  it("is taken at once when no message is near the work", async () => {
    const at = await setup();
    await at.said(at.orin, "3", "Orin, only yours.");
    const given = await at.assign("Fix it", "--from", "none");
    expect(given.code).toBe(0);
    expect(given.record!.origin).toBeUndefined();
    expect(given.warnings ?? []).toEqual([]);
  });

  it("is refused once, and then taken with a note, when the kept words did not read", async () => {
    const at = await setup();
    await at.wordsUnreadable();
    const refused = await at.assign("Fix it", "--from", "none");
    expect(refused.error).toMatchObject({ code: "work_origin_unseen" });
    expect(refused.error!.message).toContain("owner_words_unreadable");
    expect((await at.ledger()).records.size).toBe(0);
    const given = await at.assign("Fix it", "--from", noneShown(refused.error!.message)!);
    expect(given.code).toBe(0);
    expect(given.warnings!.join("\n")).toContain("owner_words_unreadable");
  });

  it("says when one kept message did not read, with a list and without one", async () => {
    const at = await setup();
    await mkdir(join(at.root, KEPT_MESSAGES), { recursive: true });
    const broken = `${String(Date.now()).padStart(15, "0")}-${"0".repeat(24)}.json`;
    await writeFile(join(at.root, KEPT_MESSAGES, broken), "{}");
    const alone = await at.assign("Fix it", "--from", "none");
    expect(alone.error).toMatchObject({ code: "work_origin_unseen" });
    const none = noneShown(alone.error!.message)!;
    const given = await at.assign("Fix it", "--from", none);
    expect(given.code).toBe(0);
    expect(given.warnings!.join("\n")).toContain("owner_words_unreadable");
    await at.said(at.juno, "2", "Fix the parser first.");
    const refused = await at.assign("Fix the lexer", "--from", "none");
    expect(refused.error).toMatchObject({ code: "work_origin_unseen" });
    expect(refused.error!.message).toContain("Fix the parser first.");
    expect(refused.error!.message).toContain("owner_words_unreadable");
    // The same list with every kept message read is another list.
    await rm(join(at.root, KEPT_MESSAGES, broken));
    const read = await at.assign("Fix the lexer", "--from", "none");
    expect(noneShown(read.error!.message)).not.toBe(noneShown(refused.error!.message));
  });
});

describe("a record near the work that has no origin of its own", () => {
  /**
   * Orin's record of the owner's message, with records written straight below it: steps of
   * Orin's, one under another, or a review Juno took up by itself, which has no parent. None names
   * an origin, and Juno's turn is for no work. They were made 30 seconds ago.
   */
  async function under(records: readonly ("reviews" | "parentId")[], joined: string[] = []) {
    const at = await setup();
    for (const digit of ["1", ...joined]) await at.owner(at.orin, digit);
    const agent = (agentId: string) =>
      ({ kind: "agent", agentId, workspaceId: CONVERSATION }) as const;
    const now = new Date(Date.now() - 30_000).toISOString();
    const storage = await openProjectStorage(at.root);
    let last = item("1");
    try {
      for (const [index, link] of records.entries()) {
        const itemId = `pli_${String(index).padStart(24, "a")}`;
        const moved = moveWork(
          storage,
          (ledger) =>
            assignWork(ledger, {
              itemId,
              by: agent(link === "reviews" ? at.juno : at.orin),
              to: agent(link === "reviews" ? at.juno : at.orin),
              title: `Record ${index}`,
              doneWhen: "It is done",
              after: [],
              [link]: last,
              now,
            }),
          { now },
        );
        expect(moved).toMatchObject({ ok: true });
        // A review reaches the message by what it reviews alone.
        if (link === "reviews")
          expect(readWorkLedger(storage).records.get(itemId)!.parentId).toBeNull();
        last = itemId;
      }
    } finally {
      await storage.close();
    }
    return { ...at, last };
  }

  it("leads to the message by its parent, which is shown, can be named, and is never copied", async () => {
    const at = await under(["parentId", "parentId"]);
    const refused = await at.assign("Test it", "--after", at.last, "--from", "none");
    expect(refused.error).toMatchObject({ code: "work_origin_unseen" });
    expect(refused.error!.message).toContain(`${message("1")} (what ${item("1")} comes from)`);
    const none = noneShown(refused.error!.message)!;
    const blank = await at.assign("Test it", "--after", at.last, "--from", none);
    expect(blank.code).toBe(0);
    expect(blank.record!.origin).toBeUndefined();
    const named = await at.assign("Test more", "--after", at.last, "--from", message("1"));
    expect(named.record).toMatchObject({ origin: item("1") });
  });

  it("leads to the message by the record it reviews", async () => {
    const at = await under(["parentId", "reviews"]);
    const refused = await at.assign("Test it", "--after", at.last, "--from", "none");
    expect(refused.error).toMatchObject({ code: "work_origin_unseen" });
    expect(refused.error!.message).toContain(`${message("1")} (what ${item("1")} comes from)`);
  });

  /** What Juno is shown for work after the last record: its lines for messages, and all of it. */
  const shownAfter = async (at: Awaited<ReturnType<typeof under>>) => {
    const text = (await at.assign("Test it", "--after", at.last)).error!.message;
    return { text, lines: text.split("\n").filter((line) => line.startsWith("- ")) };
  };
  /** The owner writes to Orin again, after the records were made and before Juno asks. */
  const wroteLater = async (at: Awaited<ReturnType<typeof under>>) => {
    await at.owner(at.orin, "3");
    await at.said(at.orin, "3", "Why is the fan loud?");
  };

  it("leads to the message of the time it was made, not to one the owner wrote there later", async () => {
    const at = await under(["parentId"]);
    await at.said(at.orin, "1", "Fix the parser.", 60);
    await wroteLater(at);
    expect((await at.ledger()).records.get(item("1"))!.origin).toBe(item("3"));
    const { text, lines } = await shownAfter(at);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(new RegExp(`^- ${message("1")} .*Fix the parser\\.$`, "u"));
    expect(lines[0]).toContain(
      `of the messages of ${item("1")} from before ${at.last} was made, the newest Lervo could read`,
    );
    expect(text).not.toContain(message("3"));
  });

  it("leads to the newest message there before it was made, and to none of another record", async () => {
    const at = await under(["parentId"], ["2"]);
    await at.said(at.orin, "1", "Fix the parser.", 60);
    await at.said(at.orin, "2", "And the lexer.", 50);
    await at.said(at.orin, "4", "Said to Orin elsewhere.", 40);
    await wroteLater(at);
    const { lines } = await shownAfter(at);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(message("2"));
  });

  it("leads to no message that joined another record of the owner's", async () => {
    const at = await under(["parentId"], ["2"]);
    await at.said(at.orin, "2", "And the lexer.", 50);
    // Newer than message 2 and before the record, but it made a record of Juno's.
    await at.owner(at.juno, "4");
    await at.said(undefined, "4", "Said to Juno.", 40);
    await wroteLater(at);
    const { lines } = await shownAfter(at);
    const then = lines.filter((line) => line.includes(`from before ${at.last} was made`));
    expect(then).toHaveLength(1);
    expect(then[0]).toContain(message("2"));
  });

  it("leads to the message of that time however much the owner wrote to the agent since it", async () => {
    const at = await under(["parentId"]);
    await at.said(at.orin, "1", "Fix the parser.", 100);
    // More than one reading of the words to an agent gives, all before the record was made.
    for (const digit of ["4", "5", "6", "7"])
      await at.said(at.orin, digit, "x".repeat(2_100), 60 - Number(digit));
    await wroteLater(at);
    const { lines } = await shownAfter(at);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(new RegExp(`^- ${message("1")} .*Fix the parser\\.$`, "u"));
  });

  it("leads to the message of that time when its kept words name no agent", async () => {
    const at = await under(["parentId"]);
    await at.said(undefined, "1", "Fix the parser.", 60);
    await wroteLater(at);
    const { lines } = await shownAfter(at);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(message("1"));
  });

  it("is said to be unknown, and not that the owner wrote again, when no message there is kept", async () => {
    const at = await under(["parentId"], ["2"]);
    const { text, lines } = await shownAfter(at);
    expect(lines).toEqual([]);
    expect(text).toContain("owner_words_origin_unknown");
    expect(text).toContain("no message the owner wrote there is kept");
    expect(text).not.toContain("again since");
    // The record names the message now, and the refusal does not say that none does.
    const named = await at.assign("Test it", "--after", at.last, "--from", message("2"));
    expect(named.error).toMatchObject({ code: "work_origin_unknown" });
    expect(named.error!.message).toContain(`${item("1")} names ${message("2")} now`);
    expect(named.error!.message).toContain(`before ${at.last} was made`);
    const other = await at.assign("Test it", "--after", at.last, "--from", message("9"));
    expect(other.error!.message).toContain("no record near this work names it");
  });

  it("is said to be unknown when the message of that time is not kept", async () => {
    const at = await under(["parentId"]);
    await wroteLater(at);
    const { text, lines } = await shownAfter(at);
    expect(lines).toEqual([]);
    expect(text).toContain("owner_words_origin_unknown");
    expect(text).toContain("the owner wrote there again since");
    expect(text).not.toContain(message("3"));
    // Nothing can be named, so none is taken at once, and the answer still says it.
    const given = await at.assign("Test it", "--after", at.last, "--from", "none");
    expect(given.code).toBe(0);
    expect(given.warnings!.join("\n")).toContain("owner_words_origin_unknown");
    // Without kept words, the later message is not one this work is known to come from.
    await rm(join(at.root, KEPT_MESSAGES), { recursive: true, force: true });
    expect(await at.assign("More", "--after", at.last, "--from", message("3"))).toMatchObject({
      error: { code: "work_origin_unknown" },
    });
  });

  it("is not said to come from an older message when a newer one of that time was never kept", async () => {
    const at = await under(["parentId"], ["2"]);
    await at.said(at.orin, "1", "Fix the parser.", 60);
    await wroteLater(at);
    const { text, lines } = await shownAfter(at);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(message("1"));
    expect(lines[0]).toContain(
      `of the messages of ${item("1")} from before ${at.last} was made, the newest Lervo could read`,
    );
    expect(text).not.toContain("came from when");
  });

  /** A kept message that does not read, said that many seconds ago. */
  const breakOne = async (at: Awaited<ReturnType<typeof under>>, secondsAgo: number) => {
    await mkdir(join(at.root, KEPT_MESSAGES), { recursive: true });
    const saidAt = String(Date.now() - secondsAgo * 1_000).padStart(15, "0");
    await writeFile(join(at.root, KEPT_MESSAGES, `${saidAt}-${"0".repeat(24)}.json`), "{}");
  };

  it("is not said to have no kept message from before when a kept one did not read", async () => {
    const at = await under(["parentId"]);
    await wroteLater(at);
    await breakOne(at, 60);
    const { text, lines } = await shownAfter(at);
    expect(lines).toEqual([]);
    expect(text).toContain("owner_words_origin_unknown");
    expect(text).toContain("the owner wrote there again since, and the message may be among");
    expect(text).not.toContain("is kept");
    // The answer to the none it names says the same.
    const given = await at.assign("Test it", "--after", at.last, "--from", noneShown(text)!);
    expect(given.code).toBe(0);
    expect(given.warnings!.join("\n")).toContain("may be among the kept ones Lervo could not read");
    expect(given.warnings!.join("\n")).not.toContain("is kept");
  });

  it("is not said to have no kept message at all when a kept one did not read", async () => {
    const at = await under(["parentId"], ["2"]);
    await breakOne(at, 60);
    const { text } = await shownAfter(at);
    expect(text).toContain("(owner_words_origin_unknown): the message may be among the kept ones");
    expect(text).not.toContain("again since");
    expect(text).not.toContain("is kept");
  });

  it("shows a message whose words may be in a kept one that did not read, and says so", async () => {
    const at = await under([]);
    await breakOne(at, 60);
    const { lines } = await shownAfter(at);
    expect(lines).toEqual([
      `- ${message("1")} (what ${item("1")} comes from): its words may be among the kept ones Lervo could not read`,
    ]);
  });

  it("is the owner's record itself, whose newest message is shown", async () => {
    const at = await under([], ["3"]);
    const { lines } = await shownAfter(at);
    expect(lines).toEqual([
      `- ${message("3")} (what ${item("1")} comes from): its words are not kept`,
    ]);
  });

  it("is read up to 16 records, itself included", async () => {
    const steps = (count: number) => Array.from({ length: count }, () => "parentId" as const);
    const within = await under(steps(15));
    expect(await within.assign("Within", "--after", within.last, "--from", "none")).toMatchObject({
      error: { code: "work_origin_unseen" },
    });
    const beyond = await under(steps(16));
    const given = await beyond.assign("Beyond", "--after", beyond.last, "--from", "none");
    expect(given.code, given.error?.message).toBe(0);
  });
});
