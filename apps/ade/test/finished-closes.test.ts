import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { VIEW_UNAVAILABLE } from "../src/chunks";
import { useClosesFinishedSubConversations } from "../src/features/workspaces/model/finished";
import { retireWorkspace } from "../src/features/workspaces/model/removal-on-demand";
import { useWorkspaceStore } from "../src/features/workspaces/model/store";
import type { Workspace } from "../src/features/workspaces/model/types";
import { useUnclosed } from "../src/features/workspaces/model/unclosed";
import { RequestFailure } from "../src/ports";
import { emptyPage } from "./empty-page";

vi.mock("../src/features/workspaces/model/removal-on-demand", () => ({ retireWorkspace: vi.fn() }));

/** How often one ending is closed while its stopped sessions' processes still leave. */
const CLOSES_WHILE_LEAVING = 3;
const DONE_AT = "2026-11-25T00:00:00Z";

const finished = (workspaceId: string): Workspace => ({
  workspaceId,
  projectId: "prj_1",
  repositoryName: "web",
  branch: "lervo/fix-the-build-1a2b3c",
  title: "Fix the build",
  provider: "claude",
  conversationMode: "native",
  sessionId: `session of ${workspaceId}`,
  preparedAt: "2026-11-24T00:00:00Z",
  parentWorkspaceId: "wsp_parent",
  doneAt: DONE_AT,
});
const FIRST = finished("wsp_a");
const SECOND = finished("wsp_b");
const THIRD = finished("wsp_c");
const LEAVING = new RequestFailure("command_failed", { coreCode: "workspace_in_use" });
const REFUSED = new RequestFailure("command_failed", { coreCode: "workspace_not_finished" });

const ports = {} as Parameters<typeof useClosesFinishedSubConversations>[0];
function Closes() {
  useClosesFinishedSubConversations(ports);
  return null;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  useWorkspaceStore.setState({ workspaces: [FIRST, SECOND], statuses: {}, selected: null });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
  useUnclosed.setState(useUnclosed.getInitialState());
});

/** Every close fails so while `during` runs; returns the closes tried in it. */
async function closesDuring(
  failure: RequestFailure,
  during: () => Promise<unknown>,
): Promise<string[]> {
  const close = vi.mocked(retireWorkspace).mockReset().mockRejectedValue(failure);
  const root = createRoot(emptyPage());
  await act(async () => root.render(createElement(Closes)));
  await act(during);
  await act(async () => root.unmount());
  // Each close names the ending it is for, so it stops once that ending no longer stands.
  for (const [input] of close.mock.calls) expect(input.finished).toBe(DONE_AT);
  return close.mock.calls.map(([input]) => input.workspaceId);
}

/** Closes both while every close fails so; returns the closes tried once no more is waiting. */
const closesRefusedWith = (failure: RequestFailure) =>
  closesDuring(failure, () => vi.runAllTimersAsync());

it("notes each conversation once, with the code, when the code that closes it did not load", async () => {
  const closed = await closesRefusedWith(new RequestFailure(VIEW_UNAVAILABLE));
  expect(closed).toEqual([FIRST.workspaceId, SECOND.workspaceId]);
  expect(useUnclosed.getState().failures).toEqual(
    closed.map((workspaceId) => ({ workspaceId, doneAt: DONE_AT, code: VIEW_UNAVAILABLE })),
  );
});

it("tries again, a bounded number of times, only while a stopped process leaves", async () => {
  const closed = await closesRefusedWith(LEAVING);
  for (const { workspaceId } of [FIRST, SECOND])
    expect(closed.filter((id) => id === workspaceId)).toHaveLength(CLOSES_WHILE_LEAVING);
  expect(useUnclosed.getState().failures).toEqual([]);
});

it("does not try again after another refusal", async () => {
  expect(await closesRefusedWith(REFUSED)).toEqual([FIRST.workspaceId, SECOND.workspaceId]);
  expect(useUnclosed.getState().failures).toEqual([]);
});

it("gives a stopped process time to leave before it tries again", async () => {
  const closed = await closesDuring(LEAVING, async () => undefined);
  expect(closed).toEqual([FIRST.workspaceId, SECOND.workspaceId]);
  expect(vi.getTimerCount()).toBe(closed.length);
});

it("closes only the ending that is new when another conversation finishes", async () => {
  const closed = await closesDuring(REFUSED, async () =>
    useWorkspaceStore.setState({ workspaces: [FIRST, SECOND, THIRD] }),
  );
  expect(closed).toEqual([FIRST.workspaceId, SECOND.workspaceId, THIRD.workspaceId]);
});
