import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { claimLineCheck, finishLineCheck } from "../src/owner-rule-line-check-cursor.js";
import type { JudgedWords } from "../src/owner-rule-send-back-record.js";
import {
  MAXIMUM_SEND_BACK_SESSIONS,
  readSendBackRecord,
  readSendBackRecords,
  SendBackRecordUnreadableError,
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
const directory = (at: string) => join(at, TURN_JUDGMENT_STATE_ROOT, "send-backs");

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

  it("never writes over a record it cannot read, and says so", async () => {
    const at = await root();
    await sendBackJudgedWords(at, session, judged());
    const [name] = await readdir(directory(at));
    const file = join(directory(at), name!);
    await writeFile(file, "{ not a record");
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
    expect(await readFile(file, "utf8")).toBe("{ not a record");
    expect(await readSendBackRecords(at, new Date(0))).toEqual({ records: [], unreadable: 1 });
  });

  it("reads a send-back its rule's end kept back, also once an older Lervo delivered it", async () => {
    const at = await root();
    await sendBackJudgedWords(at, session, judged());
    const file = join(directory(at), (await readdir(directory(at)))[0]!);
    const kept = JSON.parse(await readFile(file, "utf8")) as { sendBacks: object[] };
    const write = (fields: object) =>
      writeFile(
        file,
        JSON.stringify({ ...kept, sendBacks: [{ ...kept.sendBacks[0], ...fields }] }),
      );
    const endedAt = now.toISOString();
    await write({ endedAt });
    expect((await readSendBackRecord(at, session))?.sendBacks).toMatchObject([{ endedAt }]);
    const delivered = { endedAt, deliveredAt: endedAt, deliveredOffset: 1 };
    await write(delivered);
    expect((await readSendBackRecord(at, session))?.sendBacks).toMatchObject([delivered]);
    await write({ endedAt: 1 });
    await expect(readSendBackRecord(at, session)).rejects.toBeInstanceOf(
      SendBackRecordUnreadableError,
    );
  });

  it("keeps at most its bound of sessions, the least recently changed going first", async () => {
    const at = await root();
    for (let index = 0; index <= MAXIMUM_SEND_BACK_SESSIONS; index += 1)
      await sendBackJudgedWords(
        at,
        { provider: "claude", providerSessionId: `session-${index}` },
        judged(),
      );
    const names = (await readdir(directory(at))).filter((name) => name.endsWith(".json"));
    expect(names).toHaveLength(MAXIMUM_SEND_BACK_SESSIONS);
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
