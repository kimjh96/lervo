import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { VIEW_UNAVAILABLE } from "../src/chunks";
import { useClosesFinishedSubConversations } from "../src/features/workspaces/model/finished";
import { retireWorkspace } from "../src/features/workspaces/model/removal-on-demand";
import { useWorkspaceStore } from "../src/features/workspaces/model/store";
import type { Workspace } from "../src/features/workspaces/model/types";
import { RequestFailure } from "../src/ports";
import { emptyPage } from "./empty-page";

vi.mock("../src/features/workspaces/model/removal-on-demand", () => ({ retireWorkspace: vi.fn() }));

/** How often one ending is closed while its stopped sessions' processes still leave. */
const CLOSES_WHILE_LEAVING = 3;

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
  doneAt: "2026-11-25T00:00:00Z",
});
const FIRST = finished("wsp_a");
const SECOND = finished("wsp_b");

const warn = vi.spyOn(console, "warn");
const ports = {} as Parameters<typeof useClosesFinishedSubConversations>[0];
function Closes() {
  useClosesFinishedSubConversations(ports);
  return null;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  warn.mockReset();
  useWorkspaceStore.setState({ workspaces: [FIRST, SECOND], statuses: {}, selected: null });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
});

/** Closes both while every close fails so; returns the closes tried once no more is waiting. */
async function closesRefusedWith(failure: RequestFailure): Promise<string[]> {
  const close = vi.mocked(retireWorkspace).mockReset().mockRejectedValue(failure);
  const root = createRoot(emptyPage());
  await act(async () => root.render(createElement(Closes)));
  await act(async () => vi.runAllTimersAsync());
  await act(async () => root.unmount());
  return close.mock.calls.map(([input]) => input.workspaceId);
}

it("warns once for each conversation when the code that closes it did not load", async () => {
  const closed = await closesRefusedWith(new RequestFailure(VIEW_UNAVAILABLE));
  expect(closed).toEqual([FIRST.workspaceId, SECOND.workspaceId]);
  expect(warn.mock.calls).toEqual(
    closed.map((id) => ["finished_conversation_not_closed", VIEW_UNAVAILABLE, id]),
  );
});

it("tries again, a bounded number of times, only while a stopped process leaves", async () => {
  const leaving = new RequestFailure("command_failed", { coreCode: "workspace_in_use" });
  const closed = await closesRefusedWith(leaving);
  for (const { workspaceId } of [FIRST, SECOND])
    expect(closed.filter((id) => id === workspaceId)).toHaveLength(CLOSES_WHILE_LEAVING);
  expect(warn).not.toHaveBeenCalled();
});

it("does not try again after another refusal", async () => {
  const refused = new RequestFailure("command_failed", { coreCode: "workspace_not_finished" });
  expect(await closesRefusedWith(refused)).toEqual([FIRST.workspaceId, SECOND.workspaceId]);
  expect(warn).not.toHaveBeenCalled();
});
