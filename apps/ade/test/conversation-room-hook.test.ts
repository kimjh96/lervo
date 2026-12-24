import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { useRoomStore } from "../src/features/conversation/model/room-store";
import { useRoom } from "../src/features/conversation/view/room";
import { useWorkspaceStore } from "../src/features/workspaces";
import {
  type Adapters,
  AdaptersProvider,
  type ApplicationCommands,
  type SessionHost,
} from "../src/ports";

afterEach(() => {
  vi.unstubAllGlobals();
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
  useRoomStore.setState(useRoomStore.getInitialState());
});

/** What React needs of a page to run a component that draws nothing. */
function emptyPage() {
  vi.stubGlobal("window", { event: undefined, HTMLIFrameElement: class {} });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const document = { nodeType: 9, addEventListener: () => undefined };
  return {
    nodeType: 1,
    tagName: "DIV",
    ownerDocument: document,
    addEventListener: () => undefined,
  } as unknown as HTMLElement;
}

// The list can name the lead after the joined agents: the room made again for it followed no one.
it("follows the joined agents again in a room created again", async () => {
  const attached: string[] = [];
  const host = {
    connection: "connected",
    post: async (build: () => { sessionId: string }) => void attached.push(build().sessionId),
    request: async () => ({ items: [], hasEarlier: false, hasLater: false }),
    send: async () => undefined,
    onMessage: () => () => undefined,
    onState: () => () => undefined,
  } as unknown as SessionHost;
  const list = (agentId: string | null) =>
    useWorkspaceStore.setState({
      workspaces: [
        {
          workspaceId: "wsp_1",
          agentId,
          sessions: [{ agentId: "agt_arin", sessionId: "ses_arin" }],
        },
      ] as never,
    });
  const Room = () => {
    useRoom({
      host,
      commands: {} as ApplicationCommands,
      workspaceId: "wsp_1",
      sessionId: "ses_lead",
    });
    return null;
  };
  const adapters = { host, replacement: { identity: null } } as unknown as Adapters;
  list(null);
  const root = createRoot(emptyPage());
  await act(async () =>
    root.render(createElement(AdaptersProvider, { adapters, children: createElement(Room) })),
  );
  expect(attached).toEqual(["ses_arin"]);
  await act(async () => list("agt_lead"));
  expect(useRoomStore.getState().leadAgentId).toBe("agt_lead");
  expect(attached).toEqual(["ses_arin", "ses_arin"]);
  await act(async () => root.unmount());
});
