import {
  assignWork,
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  handedWaitEnded,
  handWait,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { HandedWaits } from "../src/work-handed-waits.js";
import type { WorkspaceSummary } from "../src/workspace-list-service.js";

const NOW = "2026-12-29T09:00:00.000Z";
const UNTIL = "2026-12-29T11:24:00.000Z";
const agent = (name: string): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${name}`,
  workspaceId: "wsp_room",
});
const eren = agent("eren");
const itemId = `pli_${"1".padStart(24, "0")}`;

function after(ledger: WorkLedger, move: WorkMove): WorkLedger {
  if (!move.ok) throw new Error(move.code);
  return foldWorkLedger(move.events, ledger);
}

/** Eren holds a record and handed Lervo a wait on it. */
function handed(on: "run" | "time"): WorkLedger {
  const given = after(
    EMPTY_WORK_LEDGER,
    assignWork(EMPTY_WORK_LEDGER, {
      itemId,
      by: eren,
      to: eren,
      title: "Look at the memory again",
      doneWhen: "It is read",
      parentId: null,
      after: [],
      now: NOW,
    }),
  );
  return after(given, handWait(given, { itemId, agent: eren, on, now: NOW, until: UNTIL }));
}

const room = {
  workspaceId: "wsp_room",
  projectId: "prj_a",
  sessions: [
    { agentId: "agt_eren", sessionId: "s1", access: "write" },
    { agentId: "agt_mira", sessionId: "s2", access: "read" },
  ],
} as unknown as WorkspaceSummary;

describe("what agents handed Lervo, in the conversation list", () => {
  it("stands with the session of its agent in its conversation, and with no other", () => {
    const waits = new HandedWaits();
    waits.among(["/a"]);
    waits.read("/a", handed("run"));
    const other = { ...room, workspaceId: "wsp_other" };
    const [shown, elsewhere] = waits.shownIn([room, other], []);
    expect(shown?.sessions).toEqual([
      {
        ...room.sessions![0],
        waits: [{ itemId, title: "Look at the memory again", on: "run", since: NOW, until: UNTIL }],
      },
      room.sessions![1],
    ]);
    expect(elsewhere).toEqual(other);
  });

  it("tells a follower of a change alone, and goes when the wait ends", () => {
    const waits = new HandedWaits();
    let told = 0;
    const unfollow = waits.follow(() => void (told += 1));
    waits.among(["/a", "/b"]);
    const ledger = handed("time");
    waits.read("/b", EMPTY_WORK_LEDGER);
    expect(told).toBe(0);
    waits.read("/a", ledger);
    waits.read("/a", ledger);
    expect(told).toBe(1);
    const end = { itemId, since: NOW, ended: "met", exit: null } as const;
    waits.read("/a", after(ledger, handedWaitEnded(ledger, end)));
    expect(told).toBe(2);
    expect(waits.shownIn([room], [])).toEqual([room]);
    unfollow();
    waits.read("/a", ledger);
    expect(told).toBe(2);
  });

  it("says which sessions' records no look has read, and tells once each is (pli_93691775)", () => {
    const waits = new HandedWaits();
    let told = 0;
    waits.follow(() => void (told += 1));
    const other = { ...room, workspaceId: "wsp_other", projectId: "prj_b" };
    const repositories = [
      { projectId: "prj_a", repositoryRoot: "/a" },
      { projectId: "prj_b", repositoryRoot: "/b" },
    ];
    const unread = () =>
      waits
        .shownIn([room, other], waits.lacks() ? repositories : [])
        .map(({ sessions }) => sessions?.every(({ waitsUnread }) => waitsUnread === true));
    expect(unread()).toEqual([true, true]);
    waits.among(["/a", "/b"]);
    expect(unread()).toEqual([true, true]);
    waits.read("/a", EMPTY_WORK_LEDGER);
    expect([unread(), told]).toEqual([[false, true], 1]);
    waits.read("/b", EMPTY_WORK_LEDGER);
    expect([unread(), told, waits.lacks()]).toEqual([[false, false], 2, false]);
    waits.read("/b", EMPTY_WORK_LEDGER);
    expect(told).toBe(2);
  });

  it("says a project is unread whose folder moved after the look, before it was read", () => {
    const waits = new HandedWaits();
    waits.among(["/old", "/b"]);
    const [moved] = waits.shownIn([room], [{ projectId: "prj_a", repositoryRoot: "/new" }]);
    expect(moved?.sessions?.map(({ waitsUnread }) => waitsUnread)).toEqual([true, true]);
  });

  it("goes with a folder that moved, and comes back with it (pli_e9b56a26)", () => {
    const waits = new HandedWaits();
    let told = 0;
    waits.follow(() => void (told += 1));
    const held = (list: WorkspaceSummary[]) => list[0]?.sessions?.[0]?.waits?.length ?? 0;
    waits.among(["/old"]);
    waits.read("/old", handed("run"));
    expect([held(waits.shownIn([room], [])), told]).toEqual([1, 1]);
    // The same records are read at the new folder, and no look reads the old one again.
    waits.among(["/new"]);
    expect([held(waits.shownIn([room], [])), told]).toEqual([0, 2]);
    waits.read("/new", handed("run"));
    expect([held(waits.shownIn([room], [])), told]).toEqual([1, 3]);
    waits.read("/new", EMPTY_WORK_LEDGER);
    expect([held(waits.shownIn([room], [])), told]).toEqual([0, 4]);
    // A repository that rests is not read again, so what it held shows with it.
    waits.among(["/old", "/new"]);
    expect([held(waits.shownIn([room], [])), told]).toEqual([1, 5]);
  });
});
