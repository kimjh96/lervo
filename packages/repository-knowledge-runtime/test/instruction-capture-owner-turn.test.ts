import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { registerAgent } from "@lervo/agent-workforce";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import { readLongOwnerTurns } from "../src/instruction-capture-long-turns.js";
import { enqueueInstructionCapture } from "../src/instruction-capture-queue.js";
import {
  findOwnerTurns,
  MAXIMUM_OWNER_TURN_RECORD_BYTES,
  MAXIMUM_OWNER_TURNS,
  OWNER_TURN_RETENTION_MILLISECONDS,
  ownerQuoteRefusal,
  recordOwnerTurn,
} from "../src/instruction-capture-owner-turn.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-owner-turns-"));
  roots.push(root);
  return root;
}

const start = Date.parse("2026-12-02T10:00:00.000Z");
const at = (milliseconds: number) => new Date(start + milliseconds);
const directory = ".lervo/state/knowledge/instruction-capture/owner-turns";

describe("the owner's recent turns", () => {
  it("finds every quoted sentence, ignoring white space, across turns and oldest first", async () => {
    const root = await repository();
    for (const [index, turn] of ["Keep it\n  short.", "Unrelated.", "Use Korean."].entries())
      await recordOwnerTurn(root, {
        turn,
        precedingAgentTurn: index === 0 ? "A long reply." : null,
        now: at(index),
      });
    expect(await findOwnerTurns(root, ["Use Korean.", "Keep it short."], at(9))).toMatchObject([
      { turn: "Keep it\n  short.", precedingAgentTurn: "A long reply." },
      { turn: "Use Korean." },
    ]);
    expect(await findOwnerTurns(root, ["Use Korean.", "Use English."], at(9))).toBeNull();
    expect(await findOwnerTurns(root, [" "], at(9))).toBeNull();
    expect(await findOwnerTurns(root, [], at(9))).toBeNull();
  });

  it("finds a sentence quoted without the team agent's @name the turn starts with", async () => {
    const root = await repository();
    await applyInitPlan(await createInitPlan({ root, projectId: "prj_owner_turn_names1" }));
    await registerAgent({ repositoryRoot: root, roleId: "developer", displayName: "Yuna" });
    for (const [index, turn] of [
      "@Yuna  첫 문장이에요. 둘째 문장이에요.",
      "@types 패키지는 지워.",
    ].entries())
      await recordOwnerTurn(root, { turn, precedingAgentTurn: null, now: at(index) });
    expect(await findOwnerTurns(root, ["첫 문장이에요."], at(2))).toHaveLength(1);
    // `@types` names no team agent, so it is part of what the owner said.
    expect(await findOwnerTurns(root, ["패키지는 지워."], at(2))).toBeNull();
  });

  it("says a quote was cut short only when every quote it misses was (pli_c1eaebe1)", async () => {
    const root = await repository();
    for (const [index, turn] of ["Never push on Friday.", "Use Korean."].entries())
      await recordOwnerTurn(root, { turn, precedingAgentTurn: null, now: at(index) });
    const refusal = async (quotes: string[], now = at(9)) => {
      expect(await findOwnerTurns(root, quotes, now)).toBeNull();
      return ownerQuoteRefusal(root, quotes, now);
    };
    expect(await refusal(["push on Friday."])).toBe("owner_words_partial");
    expect(await refusal(["push on Friday.", "Use Korean."])).toBe("owner_words_partial");
    expect(await refusal(["push on Friday.", "Use English."])).toBe("owner_words_not_found");
    expect(await refusal(["Use English."])).toBe("owner_words_not_found");
    expect(await refusal([])).toBe("owner_words_not_found");
    // A turn no longer kept is not known to hold any part.
    const later = at(OWNER_TURN_RETENTION_MILLISECONDS + 9);
    expect(await refusal(["push on Friday."], later)).toBe("owner_words_not_found");
  });

  it("answers a quote with the newest turn that holds it", async () => {
    const root = await repository();
    await recordOwnerTurn(root, { turn: "Yes.", precedingAgentTurn: "Old plan.", now: at(0) });
    await recordOwnerTurn(root, { turn: "Yes.", precedingAgentTurn: "New plan.", now: at(1) });
    expect(await findOwnerTurns(root, ["Yes."], at(2))).toMatchObject([
      { precedingAgentTurn: "New plan." },
    ]);
  });

  it("keeps the newest turns, each a bounded time, in files only the owner can read", async () => {
    const root = await repository();
    for (let index = 0; index <= MAXIMUM_OWNER_TURNS; index += 1)
      await recordOwnerTurn(root, {
        turn: `Turn ${index}.`,
        precedingAgentTurn: null,
        now: at(index),
      });
    const names = await readdir(resolve(root, directory));
    expect(names).toHaveLength(MAXIMUM_OWNER_TURNS);
    expect((await stat(resolve(root, directory, names[0]!))).mode & 0o777).toBe(0o600);
    expect(await findOwnerTurns(root, ["Turn 0."], at(300))).toBeNull();
    expect(await findOwnerTurns(root, ["Turn 1."], at(300))).toHaveLength(1);
    const later = at(OWNER_TURN_RETENTION_MILLISECONDS + 300);
    expect(await findOwnerTurns(root, ["Turn 256."], later)).toBeNull();
    await recordOwnerTurn(root, { turn: "Later.", precedingAgentTurn: null, now: later });
    expect(await readdir(resolve(root, directory))).toHaveLength(1);
  });
});

/** A turn of about `bytes` UTF-8 bytes, Korean as the owner writes, with `rule` in the middle. */
function longTurn(bytes: number, rule: string): string {
  const paragraph = "이 문단은 규칙과 상관없는 배경 설명이에요. ".repeat(20);
  const half = "\n\n".concat(paragraph).repeat(Math.ceil(bytes / 2 / Buffer.byteLength(paragraph)));
  return `${half}\n\n${rule}${half}`;
}

const RULE = "모든 모듈은 한 가지 책임만 가져요.";

describe("the owner's long turns (pli_422610ee)", () => {
  it("keeps a 64 KiB turn, so an agent can quote a sentence from it", async () => {
    const root = await repository();
    const turn = longTurn(64 * 1024, RULE);
    expect(Buffer.byteLength(turn)).toBeGreaterThanOrEqual(64 * 1024);
    expect(await recordOwnerTurn(root, { turn, precedingAgentTurn: null, now: at(0) })).toBe(
      "kept",
    );
    expect(await findOwnerTurns(root, [RULE], at(1))).toMatchObject([{ turn }]);
    expect(await readLongOwnerTurns(root, at(1))).toBeNull();
  });

  it("counts a turn too long to keep with its size, and shows it for seven days", async () => {
    const root = await repository();
    const turn = longTurn(MAXIMUM_OWNER_TURN_RECORD_BYTES, RULE);
    const bytes = Buffer.byteLength(turn);
    expect(await recordOwnerTurn(root, { turn, precedingAgentTurn: null, now: at(0) })).toBe(
      "too_long",
    );
    expect(await findOwnerTurns(root, [RULE], at(1))).toBeNull();
    expect(await readLongOwnerTurns(root, at(1))).toMatchObject({
      unkept: { count: 1, largestBytes: bytes },
      unassessed: null,
    });
    await recordOwnerTurn(root, { turn: `${turn}더`, precedingAgentTurn: null, now: at(2) });
    expect((await readLongOwnerTurns(root, at(3)))?.unkept).toMatchObject({
      count: 2,
      largestBytes: bytes + Buffer.byteLength("더"),
      since: at(0).toISOString(),
    });
    expect(await readLongOwnerTurns(root, at(OWNER_TURN_RETENTION_MILLISECONDS + 2))).toBeNull();
  });

  it("keeps a numbered turn over the assessment bound and counts it as not assessed, once", async () => {
    const root = await repository();
    const enqueue = (ownerTurn: string, messageId: string, now: Date) =>
      enqueueInstructionCapture({
        repositoryRoot: root,
        source: "conversation",
        provider: "claude",
        ownerTurn,
        precedingAgentTurn: null,
        messageId,
        now,
      });
    const turn = longTurn(20 * 1024, RULE);
    expect(await enqueue(turn, "msg_long_1", at(0))).toEqual({
      status: "skipped",
      reason: "turn_too_large",
    });
    expect(await findOwnerTurns(root, [RULE], at(1))).toHaveLength(1);
    expect(await readLongOwnerTurns(root, at(1))).toMatchObject({
      unkept: null,
      unassessed: { count: 1, largestBytes: Buffer.byteLength(turn) },
    });
    // A turn too long to keep is counted as not kept, not again as not assessed.
    await enqueue(longTurn(MAXIMUM_OWNER_TURN_RECORD_BYTES, RULE), "msg_long_2", at(2));
    expect(await readLongOwnerTurns(root, at(3))).toMatchObject({
      unkept: { count: 1 },
      unassessed: { count: 1 },
    });
  });
});
