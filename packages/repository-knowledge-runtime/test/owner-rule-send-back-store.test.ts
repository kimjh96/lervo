import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import { claimLineCheck, finishLineCheck } from "../src/owner-rule-line-check-cursor.js";
import type { JudgedWords, RuleSendBackRecord } from "../src/owner-rule-send-back-record.js";
import {
  MAXIMUM_SEND_BACK_SESSIONS,
  readSendBackRecord,
  readSendBackRecords,
  SendBackRecordUnreadableError,
  updateSendBackRecord,
} from "../src/owner-rule-send-back-store.js";
import { sendBackJudgedWords, sendBackTurnJudgment } from "../src/owner-rule-send-back.js";
import { TURN_JUDGMENT_STATE_ROOT } from "../src/owner-rule-turn-judgments.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function root(): Promise<string> {
  const made = await mkdtemp(join(tmpdir(), "lervo-send-back-"));
  roots.push(made);
  return made;
}

const now = new Date("2026-12-20T09:00:00.000Z");
const PATH = "/transcripts/session.jsonl";
const session = { provider: "claude" as const, providerSessionId: "session-1" };
// A line check reads its words from the transcript, so it knows where each break is.
const found = { ruleId: "rule_language", quote: "Now the diffs.", at: 40 };
const judged = (fields: Partial<JudgedWords> = {}): JudgedWords => ({
  source: "line_check",
  path: PATH,
  range: { start: 0, end: 100 },
  subjects: new Map([["rule_language", "Conversation language is Korean."]]),
  violations: [found],
  send: [found],
  words: true,
  now,
  ...fields,
});
/** What a release before ADR-1217 holds while it reads and rewrites a session's file. */
const earlierLock = (at: string) => join(at, TURN_JUDGMENT_STATE_ROOT, "send-backs.lock");
const databasePath = (at: string) => join(at, TURN_JUDGMENT_STATE_ROOT, "send-backs-v1.sqlite");
function inDatabase<T>(at: string, run: (database: DatabaseSync) => T): T {
  const database = new DatabaseSync(databasePath(at));
  try {
    return run(database);
  } finally {
    database.close();
  }
}
/** The one row's text. */
const contentOf = (at: string) =>
  inDatabase(at, (database) => {
    const row = database.prepare("SELECT content FROM records").get();
    return (row as { content: string }).content;
  });
/** Another text in the one row, or no row. */
const setContent = (at: string, content: string | null) =>
  inDatabase(at, (database) =>
    content === null
      ? database.exec("DELETE FROM records")
      : void database.prepare("UPDATE records SET content = ?").run(content),
  );
/** Where a release before ADR-1217 kept this session's record. */
async function earlierFile(at: string): Promise<string> {
  const directory = join(at, TURN_JUDGMENT_STATE_ROOT, "send-backs");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const key = createHash("sha256").update("claude\0session-1").digest("hex").slice(0, 32);
  return join(directory, `${key}.json`);
}

describe("the send-back store (ADR-0854)", () => {
  it("takes no lock and keeps no file for a judgment that changes nothing", async () => {
    const at = await root();
    expect(await sendBackJudgedWords(at, session, judged({ violations: [], send: [] }))).toBe(
      false,
    );
    await expect(readdir(join(at, TURN_JUDGMENT_STATE_ROOT))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await sendBackJudgedWords(at, session, judged())).toBe(true);
    // The same break again changes nothing.
    expect(await sendBackJudgedWords(at, session, judged())).toBe(false);
    expect((await readSendBackRecord(at, session))?.sendBacks).toMatchObject([
      { quote: "Now the diffs." },
    ]);
  });

  it.each([
    ["the session's row", async (at: string) => setContent(at, "{ not a record"), contentOf],
    [
      "the file an earlier release kept",
      async (at: string) => {
        setContent(at, null);
        await writeFile(await earlierFile(at), "{ not a record");
      },
      async (at: string) => readFile(await earlierFile(at), "utf8"),
    ],
  ])("never writes over a record it cannot read, and says so: %s", async (_what, spoil, seen) => {
    const at = await root();
    await sendBackJudgedWords(at, session, judged());
    await spoil(at);
    const unreadable = await seen(at);
    await expect(readSendBackRecord(at, session)).rejects.toBeInstanceOf(
      SendBackRecordUnreadableError,
    );
    const entry = { turnKey: "turn_1", provider: "claude", session: { id: "session-1" } };
    expect(
      await sendBackTurnJudgment(
        at,
        entry as Parameters<typeof sendBackTurnJudgment>[1],
        judged({ range: { start: 200, end: 300 } }),
      ),
    ).toBe("unwritten");
    expect(await seen(at)).toBe(unreadable);
    expect(await readSendBackRecords(at, new Date(0))).toEqual({ records: [], unreadable: 1 });
  });

  it("reads a send-back its rule's end kept back, also once an older Lervo delivered it", async () => {
    const at = await root();
    await sendBackJudgedWords(at, session, judged());
    const kept = JSON.parse(contentOf(at)) as { sendBacks: object[] };
    const write = (fields: object) =>
      setContent(at, JSON.stringify({ ...kept, sendBacks: [{ ...kept.sendBacks[0], ...fields }] }));
    const endedAt = now.toISOString();
    write({ endedAt });
    expect((await readSendBackRecord(at, session))?.sendBacks).toMatchObject([{ endedAt }]);
    const delivered = { endedAt, deliveredAt: endedAt, deliveredOffset: 1 };
    write(delivered);
    expect((await readSendBackRecord(at, session))?.sendBacks).toMatchObject([delivered]);
    write({ endedAt: 1 });
    await expect(readSendBackRecord(at, session)).rejects.toBeInstanceOf(
      SendBackRecordUnreadableError,
    );
  });

  it("takes in what a file of an earlier release holds, beside the session's row too", async () => {
    const at = await root();
    await sendBackJudgedWords(at, session, judged());
    const file = await earlierFile(at);
    // An upgrade: the record is a file, and there is no row yet.
    await writeFile(file, contentOf(at));
    setContent(at, null);
    const quotes = async () =>
      (await readSendBackRecord(at, session))?.sendBacks.map(({ quote }) => quote);
    expect(await quotes()).toEqual(["Now the diffs."]);
    expect((await readSendBackRecords(at, new Date(0))).records).toHaveLength(1);
    const readTo = (checkedTo: number) =>
      updateSendBackRecord(
        at,
        session,
        (current) => ({ record: { ...current!, checkedTo }, result: null }),
        { waitMs: 200 },
      );
    await readTo(200);
    expect(existsSync(file)).toBe(false);
    expect(await readSendBackRecord(at, session)).toMatchObject({
      checkedTo: 200,
      sendBacks: [{ quote: "Now the diffs." }],
    });
    // A process of the earlier release, still running, writes a file of its own beside the row.
    const row = JSON.parse(contentOf(at)) as { sendBacks: object[] };
    const late = { ...row.sendBacks[0], id: "late", quote: "Late words." };
    const beside = JSON.stringify({ ...row, checkedTo: 0, sendBacks: [row.sendBacks[0], late] });
    await writeFile(file, beside);
    expect(await quotes()).toEqual(["Now the diffs.", "Late words."]);
    await readTo(300);
    expect(existsSync(file)).toBe(false);
    expect(await readSendBackRecord(at, session)).toMatchObject({ checkedTo: 300 });
    expect(await quotes()).toEqual(["Now the diffs.", "Late words."]);
  });

  it("keeps what a process of an earlier release adds while its file is taken in", async () => {
    const at = await root();
    await sendBackJudgedWords(at, session, judged());
    const file = await earlierFile(at);
    await writeFile(file, contentOf(at));
    setContent(at, null);
    /** That process adds one under its lock, or is refused while another holds it. */
    const earlierAdds = () => {
      const lock = new DatabaseSync(earlierLock(at));
      try {
        lock.exec("BEGIN IMMEDIATE");
        const held = existsSync(file)
          ? (JSON.parse(readFileSync(file, "utf8")) as { sendBacks: object[] })
          : { ...(JSON.parse(contentOf(at)) as { sendBacks: object[] }), sendBacks: [] };
        const late = { ...first, id: "late", quote: "Late words." };
        writeFileSync(file, JSON.stringify({ ...held, sendBacks: [...held.sendBacks, late] }));
        return "added";
      } catch (error) {
        if ((error as { errcode?: number }).errcode !== 5) throw error;
        return "waits";
      } finally {
        lock.close();
      }
    };
    const first = (await readSendBackRecord(at, session))!.sendBacks[0]!;
    const answer = await updateSendBackRecord(
      at,
      session,
      // Between the read of the file and its removal.
      (current) => ({ record: { ...current!, checkedTo: 200 }, result: earlierAdds() }),
      { waitMs: 200 },
    );
    if (answer === "waits") expect(earlierAdds()).toBe("added");
    expect((await readSendBackRecord(at, session))?.sendBacks.map(({ quote }) => quote)).toEqual([
      "Now the diffs.",
      "Late words.",
    ]);
  });

  it("opens the earlier release's lock only while a file of it is there", async () => {
    const at = await root();
    await sendBackJudgedWords(at, session, judged());
    expect(existsSync(earlierLock(at))).toBe(false);
    await writeFile(await earlierFile(at), contentOf(at));
    const readOn = (current: RuleSendBackRecord | null) => ({
      record: { ...current!, checkedTo: 200 },
      result: null,
    });
    await updateSendBackRecord(at, session, readOn, { waitMs: 200 });
    expect(existsSync(earlierLock(at))).toBe(true);
  });

  it("leaves a database it cannot use as it is, and says so at each use", async () => {
    const at = await root();
    await sendBackJudgedWords(at, session, judged());
    for (const suffix of ["-wal", "-shm"])
      await rm(`${databasePath(at)}${suffix}`, { force: true });
    const damaged = "no database, and longer than the header of one is: ".repeat(4);
    await writeFile(databasePath(at), damaged);
    await expect(readSendBackRecord(at, session)).rejects.toBeInstanceOf(
      SendBackRecordUnreadableError,
    );
    await expect(readSendBackRecords(at, new Date(0))).rejects.toBeInstanceOf(
      SendBackRecordUnreadableError,
    );
    await expect(sendBackJudgedWords(at, session, judged())).rejects.toBeInstanceOf(
      SendBackRecordUnreadableError,
    );
    expect(await readFile(databasePath(at), "utf8")).toBe(damaged);
  });

  it("removes files no session came back for, 30 days after their last change", async () => {
    const at = await root();
    const directory = join(await earlierFile(at), "..");
    const names = ["a", "b"].map((digit) => `${digit.repeat(32)}.json`);
    const day = 24 * 60 * 60 * 1_000;
    for (const [index, name] of names.entries()) {
      await writeFile(join(directory, name), "{}");
      const changed = new Date(now.getTime() - (29 + 2 * index) * day);
      await utimes(join(directory, name), changed, changed);
    }
    await sendBackJudgedWords(at, session, judged());
    expect(await readdir(directory)).toEqual([names[0]]);
  });

  it("keeps at most its bound of sessions, the least recently changed going first", async () => {
    const at = await root();
    for (let index = 0; index <= MAXIMUM_SEND_BACK_SESSIONS; index += 1)
      await sendBackJudgedWords(
        at,
        { provider: "claude", providerSessionId: `session-${index}` },
        judged(),
      );
    expect((await readSendBackRecords(at, new Date(0))).records).toHaveLength(
      MAXIMUM_SEND_BACK_SESSIONS,
    );
    expect(
      await readSendBackRecord(at, { provider: "claude", providerSessionId: "session-0" }),
    ).toBeNull();
    expect(
      await readSendBackRecord(at, {
        provider: "claude",
        providerSessionId: `session-${MAXIMUM_SEND_BACK_SESSIONS}`,
      }),
    ).not.toBeNull();
  }, 60_000);

  it("claims a stretch under the lock and finishes it only while the claim holds", async () => {
    const at = await root();
    const claim = await claimLineCheck(
      at,
      session,
      { path: PATH, size: 500, ownStart: 0, now },
      { waitMs: 200 },
    );
    expect(claim).toMatchObject({ start: 0, end: 500 });
    expect(
      await claimLineCheck(
        at,
        session,
        { path: PATH, size: 600, ownStart: 0, now },
        { waitMs: 200 },
      ),
    ).toBeNull();
    const finding = {
      end: 480,
      unchecked: 0,
      retold: 0,
      judged: judged({ range: { start: 0, end: 480 } }),
    };
    expect(await finishLineCheck(at, session, claim!, finding, { waitMs: 200, now })).toBe(true);
    // Finished once: the claim no longer holds.
    expect(await finishLineCheck(at, session, claim!, finding, { waitMs: 200, now })).toBe(false);
    expect(await readSendBackRecord(at, session)).toMatchObject({
      transcriptPath: PATH,
      checkedTo: 480,
      sendBacks: [{ source: "line_check", quote: "Now the diffs." }],
    });
  });
});
