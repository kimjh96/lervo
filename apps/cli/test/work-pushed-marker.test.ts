import { appendFile, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  assignWork,
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  ownerWrote,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { claimPushedHeads } from "../src/work-pushed-marker.js";
import { saveTurnEnd, type TurnAt } from "../src/work-room-turn-end.js";

// ADR-0789: the heads Lervo's pre-push hook names are claimed by the turn's end in that checkout,
// kept with the record the turn was for, and removed only once that is written.
const at = "2026-12-08T12:00:00.000Z";
/** The time the hook writes, in whole UTC seconds. */
const pushedAt = "2026-12-08T12:00:00Z";
const party = (agentId: string): WorkAgent => ({ kind: "agent", agentId, workspaceId: "wsp_room" });
const yuna = party("agt_yuna");
const juno = party("agt_juno");
const root = `pli_${"f".repeat(24)}`;
const itemId = `pli_${"1".padStart(24, "0")}`;
const [a, b] = ["a".repeat(40), "b".repeat(40)];

const checkouts: string[] = [];
afterEach(async () => {
  await Promise.all(checkouts.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

/** A checkout whose Git directory holds a pushed-heads marker with `lines`. */
async function checkout(lines: readonly string[]) {
  const top = await mkdtemp(join(tmpdir(), "lervo-pushed-"));
  checkouts.push(top);
  const lervo = join(top, ".git", "lervo");
  await mkdir(lervo, { recursive: true });
  if (lines.length > 0) await writeFile(join(lervo, "pushed"), `${lines.join("\n")}\n`);
  return { top, lervo };
}

describe("the pushed-heads marker (ADR-0789)", () => {
  it("reads each branch head once and leaves a line appended after the claim", async () => {
    const { top, lervo } = await checkout([
      `${a} refs/heads/juno/work ${pushedAt}`,
      `${a} refs/heads/juno/work ${pushedAt}`,
      `${b} refs/tags/v1.0.0 ${pushedAt}`,
      `${"0".repeat(39)} refs/heads/short ${pushedAt}`,
      "not a head",
      `${b} refs/heads/juno/other ${pushedAt}`,
    ]);
    const claimed = await claimPushedHeads(top);
    expect(claimed?.heads).toEqual([
      { commit: a, ref: "refs/heads/juno/work" },
      { commit: b, ref: "refs/heads/juno/other" },
    ]);
    // The hook appends while the turn's end writes: that line starts a new marker.
    await appendFile(join(lervo, "pushed"), `${b} refs/heads/juno/later ${pushedAt}\n`);
    await claimed?.release();
    expect(await readdir(lervo)).toEqual(["pushed"]);
    expect((await claimPushedHeads(top))?.heads).toEqual([
      { commit: b, ref: "refs/heads/juno/later" },
    ]);
  });

  it("orders heads by the time they were pushed, not by the file that holds them", async () => {
    const ref = "refs/heads/juno/work";
    const [c, d] = ["c".repeat(40), "d".repeat(40)];
    // A later push started the marker after an earlier end claimed `a` and `b` and stopped; a
    // second stopped end left `c`, pushed between them, in a claim whose name sorts first.
    const { top, lervo } = await checkout([
      `${d} ${ref} 2026-12-08T13:00:00Z`,
      `${a} ${ref} 2026-12-08T13:00:00Z`,
    ]);
    await writeFile(
      join(lervo, `pushed.9.${"f".repeat(16)}`),
      `${a} ${ref} 2026-12-08T10:00:00Z\n${b} ${ref} 2026-12-08T11:00:00Z\n`,
    );
    await writeFile(
      join(lervo, `pushed.1.${"0".repeat(16)}`),
      `${c} ${ref} 2026-12-08T12:00:00Z\n`,
    );
    await writeFile(join(lervo, "pushed.lock"), `${c} ${ref} 2026-12-08T14:00:00Z\n`);
    const claimed = await claimPushedHeads(top);
    // `a`, pushed again with `d`, counts at that latest push; a file not of the marker is not read.
    expect(claimed?.heads.map(({ commit }) => commit)).toEqual([b, c, d, a]);
    await claimed?.release();
    expect(await readdir(lervo)).toEqual(["pushed.lock"]);
  });

  it("reads a claim an earlier end left before the marker within the same second", async () => {
    const ref = "refs/heads/juno/work";
    const { top, lervo } = await checkout([`${b} ${ref} ${pushedAt}`]);
    await writeFile(join(lervo, `pushed.9.${"f".repeat(16)}`), `${a} ${ref} ${pushedAt}\n`);
    expect((await claimPushedHeads(top))?.heads.map(({ commit }) => commit)).toEqual([a, b]);
  });

  it("skips a line whose time is not the hook's, or that has no time", async () => {
    const { top } = await checkout([`${a} refs/heads/juno/work ${at}`]);
    expect((await claimPushedHeads(top))?.heads).toEqual([]);
    const timed = await checkout([
      `${a} refs/heads/juno/one`,
      `${b} refs/heads/juno/two ${pushedAt}`,
    ]);
    expect((await claimPushedHeads(timed.top))?.heads).toEqual([
      { commit: b, ref: "refs/heads/juno/two" },
    ]);
  });

  it("is nothing outside Git and keeps nothing from an oversized marker", async () => {
    const outside = await mkdtemp(join(tmpdir(), "lervo-pushed-none-"));
    checkouts.push(outside);
    expect(await claimPushedHeads(outside)).toBeNull();
    const { top } = await checkout([`${a} refs/heads/big ${pushedAt}`.padEnd(70 * 1024, " ")]);
    expect((await claimPushedHeads(top))?.heads).toEqual([]);
  });
});

function apply(ledger: WorkLedger, move: WorkMove): WorkLedger {
  if (!move.ok) throw new Error(move.code);
  return foldWorkLedger(move.events, ledger);
}

/** Juno holds `itemId`, which Yuna gave it, and its turn for it ends in `top`. */
function room(top: string, refuse = false) {
  let ledger = apply(
    EMPTY_WORK_LEDGER,
    ownerWrote(EMPTY_WORK_LEDGER, {
      agent: yuna,
      itemId: root,
      title: "O",
      startsTurn: true,
      now: at,
    }),
  );
  const input = { itemId, by: yuna, to: juno, parentId: root, title: "Work", doneWhen: "done" };
  ledger = apply(ledger, assignWork(ledger, { ...input, after: [], now: at }));
  const claims: string[] = [];
  const ports = {
    ledger: async () => ledger,
    move: async (_root: string, decide: (current: WorkLedger) => WorkMove): Promise<WorkMove> => {
      const move = decide(ledger);
      if (refuse) return { ok: false, code: "work_unknown", itemId, involves: [] };
      if (move.ok) ledger = foldWorkLedger(move.events, ledger);
      return move;
    },
    changedFiles: async () => false,
    landed: async () => ({ landed: new Map(), misses: new Map() }),
    pushed: async (sessionId: string) => {
      claims.push(sessionId);
      return claimPushedHeads(top);
    },
    mentioned: () => undefined,
    sessionDigest: async () => null,
  };
  const turnAt: TurnAt = {
    root: top,
    sessionId: "ses_juno",
    agent: juno,
    team: [],
    turn: { itemId, shown: [], startedMs: 0 },
  };
  return { ports, turnAt, claims, ledger: () => ledger };
}

const ended = { end: { kind: "normal" as const }, text: null, said: [] };

describe("a turn's end that keeps its pushed heads (ADR-0789)", () => {
  it("keeps them with the record the turn was for and removes the marker", async () => {
    const { top, lervo } = await checkout([`${a} refs/heads/juno/work ${pushedAt}`]);
    const { ports, turnAt, ledger } = room(top);
    await saveTurnEnd(ports, turnAt, ended, "whole");
    expect(ledger().pushed.get(itemId)?.heads).toEqual([
      { commit: a, ref: "refs/heads/juno/work" },
    ]);
    expect(await readdir(lervo)).toEqual([]);
  });

  it("leaves the marker to the held part when only the names are saved", async () => {
    const { top, lervo } = await checkout([`${a} refs/heads/juno/work ${pushedAt}`]);
    const { ports, turnAt, claims, ledger } = room(top);
    await saveTurnEnd(ports, turnAt, ended, "names");
    expect(claims).toEqual([]);
    expect(ledger().pushed.get(itemId)).toBeUndefined();
    expect(await readdir(lervo)).toEqual(["pushed"]);
    await saveTurnEnd(ports, turnAt, ended, "held", { earlier: [], since: at });
    expect(ledger().pushed.get(itemId)?.heads).toHaveLength(1);
  });

  it("keeps the marker for the next end when the end is not written", async () => {
    const { top, lervo } = await checkout([`${a} refs/heads/juno/work ${pushedAt}`]);
    const { ports, turnAt } = room(top, true);
    await saveTurnEnd(ports, turnAt, ended, "whole");
    const left = await readdir(lervo);
    expect(left).toHaveLength(1);
    expect((await claimPushedHeads(top))?.heads).toEqual([
      { commit: a, ref: "refs/heads/juno/work" },
    ]);
  });
});
