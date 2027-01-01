import type { HostedStreamDecoder } from "@lervo/adapter-contract";
import {
  assignWork,
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  handWait,
  sha256,
  type WorkAgent,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CoreLinkHandlers } from "../src/core-link-handlers.js";
import { residentCoreLinkHandlers } from "../src/core-link-resident-handlers.js";
import { TURN_END_WAIT_MS } from "../src/core-link-wait.js";
import { CoreLinkWork } from "../src/core-link-work.js";
import type { WorkLink } from "../src/work-link.js";
import type { WorkRoomPorts } from "../src/work-room-port-contract.js";

/** What the resident link was given to say what its looks read, in place of a link that looks. */
const looks = vi.hoisted(() => ({ shown: undefined as Partial<WorkRoomPorts> | undefined }));
vi.mock("../src/work-link-resident.js", () => ({
  residentWorkLink: (_report: unknown, _notice: unknown, _joins: unknown, shown: object) => {
    looks.shown = shown;
    return {};
  },
}));
vi.mock("../src/core-link-list-changes.js", () => ({
  watchListChanges: () => ({ ready: Promise.resolve(), stop: () => undefined }),
}));

/** Records in which the agent holds one work and handed Lervo a command on it. */
function handedCommand(agent: WorkAgent) {
  const now = "2026-12-29T09:00:00.000Z";
  const itemId = `pli_${"1".padStart(24, "0")}`;
  const after = (ledger: typeof EMPTY_WORK_LEDGER, move: WorkMove) => {
    if (!move.ok) throw new Error(move.code);
    return foldWorkLedger(move.events, ledger);
  };
  const given = after(
    EMPTY_WORK_LEDGER,
    assignWork(EMPTY_WORK_LEDGER, {
      itemId,
      by: agent,
      to: agent,
      title: "Run the checks",
      doneWhen: "They pass",
      parentId: null,
      after: [],
      now,
    }),
  );
  const until = "2026-12-29T21:00:00.000Z";
  return after(given, handWait(given, { itemId, agent, on: "run", now, until }));
}

describe("the resident process's handlers", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("show in the conversation list what the looks read, and say when it changes (pli_e9b56a26)", async () => {
    const sessions = [{ agentId: "agt_eren", sessionId: "s1", access: "write" }];
    const workspaces = [{ workspaceId: "wsp_room", projectId: "prj_a", sessions }];
    const handlers = residentCoreLinkHandlers(
      { listWorkspaces: async () => ({ workspaces }) } as unknown as CoreLinkHandlers,
      new Set(),
      () => undefined,
      async () => [{ projectId: "prj_a", repositoryRoot: "/a" }] as never,
    );
    const changes: unknown[] = [];
    const watch = handlers.watchListChanges!((change) => void changes.push(change));
    const waits = async () =>
      (await handlers.listWorkspaces()).workspaces[0]?.sessions?.[0]?.waits?.map(({ on }) => on);
    handlers.workLink!(() => undefined);
    const agent: WorkAgent = { kind: "agent", agentId: "agt_eren", workspaceId: "wsp_room" };
    const unread = async () =>
      (await handlers.listWorkspaces()).workspaces[0]?.sessions?.[0]?.waitsUnread;
    looks.shown?.rootsListed?.(["/a"]);
    expect([await waits(), await unread(), changes]).toEqual([undefined, true, []]);
    looks.shown?.recordsRead?.("/a", handedCommand(agent));
    expect([await waits(), await unread(), changes]).toEqual([
      ["run"],
      undefined,
      [{ list: "workspaces" }],
    ]);
    looks.shown?.rootsListed?.([]);
    expect([await waits(), changes.length]).toEqual([undefined, 2]);
    watch.stop();
    looks.shown?.rootsListed?.(["/a"]);
    expect(changes).toHaveLength(2);
  });

  // pli_de01bf8e: the serve command's handlers without `report` passed every test (Orin, M9 on
  // #1728), and a late turn end then went to no log.
  it("log a late turn end to the session host's log they are given", async () => {
    const reported: string[] = [];
    const { report } = residentCoreLinkHandlers(
      {} as CoreLinkHandlers,
      new Set(),
      (line) => void reported.push(line),
      async () => [],
    );
    // Records that never settle; the notices are kept in memory only, as the late test keeps them.
    const link = {
      placeOf: () => ({ given: [], ahead: 0, aheadBy: {} }),
      output: () => new Promise(() => undefined),
    } as unknown as WorkLink;
    const work = new CoreLinkWork(
      { workLink: () => link, ...(report === undefined ? {} : { report }) },
      () => undefined,
    );
    const decoder = { takeTurnEnds: () => [{ kind: "normal" }] } as unknown as HostedStreamDecoder;
    const due = work.due("s1", decoder, [], null);
    expect(due).not.toBeNull();
    work.answerEnd(due!, () => undefined);
    await vi.advanceTimersByTimeAsync(TURN_END_WAIT_MS);
    expect(reported).toEqual([
      `work_turn_late session=${sha256("s1")} given=none ahead=0 ahead_by=none waited_ms=${TURN_END_WAIT_MS}`,
    ]);
  });
});
