import { describe, expect, it } from "vitest";

import { agent, Room, yuna } from "./work-record-fixture.js";

// pli_c052de13 replays 2026-12-06: a weekly limit stopped two running sessions at 01:05Z with a
// named reset of 16:00Z, other sessions answered again from 01:06Z, and calls to the two held
// sessions waited for the named time. A normal answer of the same agent now ends its limited holds.
// pli_21d535cb: a held agent is never called, so Sena, Orin, and Haru stayed held to 12-13 after the
// weekly limit lifted; a normal answer on the same provider account ends every limited hold on it.
const sena = agent("sena");
const senaElsewhere = agent("sena", "wsp_other");
const haru = agent("haru");
const orin = agent("orin");
const RESET = "2026-12-06T16:00:00.000Z";
const SOON = "2026-12-06T01:10:00.000Z";
const CLAUDE = { provider: "claude" } as const;

/** Sena works in two conversations; the room's session meets the limit, then gets new work. */
function limitedSena(account: { readonly provider?: string } = {}) {
  const room = new Room();
  const root = room.owner(yuna);
  const first = room.given(yuna, sena, root, "first");
  room.calls();
  room.end(sena, first, { ending: { kind: "limited", until: RESET }, ...account });
  const next = room.given(yuna, sena, root, "next");
  const other = room.given(yuna, senaElsewhere, root, "other");
  return { room, root, next, other };
}

describe("a usage-limit hold", () => {
  it("withholds the call until the named reset while nothing shows the limit cleared", () => {
    const { room, next, other } = limitedSena();
    const calls = room.calls(SOON);
    expect(calls).not.toContain(`sena:${next}`);
    expect(calls).toContain(`sena:${other}`);
  });

  it("ends when the same agent answers normally in another conversation", () => {
    const { room, next, other } = limitedSena();
    room.calls(SOON);
    const move = room.end(senaElsewhere, other);
    expect(move.ok).toBe(true);
    if (!move.ok) return;
    expect(move.events).toContainEqual({
      type: "plan.work.held",
      payload: { agentId: sena.agentId, workspaceId: sena.workspaceId, reason: null, until: null },
    });
    expect(room.ledger.holds.size).toBe(0);
    expect(room.calls(SOON)).toContain(`sena:${next}`);
  });

  it("ends when the held session itself answers normally", () => {
    const { room, next } = limitedSena();
    room.calls(SOON);
    room.end(sena, next);
    expect(room.ledger.holds.size).toBe(0);
  });

  it("stays for an answer that is not normal, and for another agent's answer", () => {
    const { room, root, other } = limitedSena();
    room.calls(SOON);
    room.end(senaElsewhere, other, { ending: { kind: "cut_off" } });
    room.end(senaElsewhere, other, { ending: { kind: "failed" } });
    const haruWork = room.given(yuna, haru, root, "haru");
    room.calls(SOON);
    room.end(haru, haruWork);
    expect([...room.ledger.holds.values()]).toEqual([
      { agentId: sena.agentId, workspaceId: sena.workspaceId, reason: "limited", until: RESET },
    ]);
  });

  it("leaves the owner's stop as it is", () => {
    const { room, other } = limitedSena();
    room.stop(sena);
    room.calls(SOON);
    room.end(senaElsewhere, other);
    expect([...room.ledger.holds.values()].map((hold) => hold.reason)).toEqual(["stopped"]);
  });

  it("names the provider whose account met the limit", () => {
    const { room } = limitedSena(CLAUDE);
    expect([...room.ledger.holds.values()]).toEqual([
      {
        agentId: sena.agentId,
        workspaceId: sena.workspaceId,
        reason: "limited",
        until: RESET,
        provider: "claude",
      },
    ]);
  });

  it("ends for every agent held on the account when another agent answers normally on it", () => {
    const { room, root, next } = limitedSena(CLAUDE);
    const orinFirst = room.given(yuna, orin, root, "orin first");
    room.calls();
    room.end(orin, orinFirst, { ending: { kind: "limited", until: RESET }, ...CLAUDE });
    const orinNext = room.given(yuna, orin, root, "orin next");
    const haruWork = room.given(yuna, haru, root, "haru");
    expect(room.calls(SOON)).toEqual([`haru:${haruWork}`]);
    room.end(haru, haruWork, CLAUDE);
    expect(room.ledger.holds.size).toBe(0);
    expect(room.calls(SOON)).toEqual(expect.arrayContaining([`sena:${next}`, `orin:${orinNext}`]));
  });

  it("stays for a normal answer on another provider, and for one whose provider is unknown", () => {
    const { room, root } = limitedSena(CLAUDE);
    const haruWork = room.given(yuna, haru, root, "haru");
    room.calls(SOON);
    room.end(haru, haruWork, { provider: "codex" });
    room.end(haru, haruWork);
    expect([...room.ledger.holds.values()].map((hold) => hold.provider)).toEqual(["claude"]);
  });

  it("ends a hold recorded before holds named their provider on any provider's normal answer", () => {
    const { room, root } = limitedSena();
    const haruWork = room.given(yuna, haru, root, "haru");
    room.calls(SOON);
    room.end(haru, haruWork, { provider: "codex" });
    expect(room.ledger.holds.size).toBe(0);
  });
});
