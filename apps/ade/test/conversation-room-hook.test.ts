import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { useAgentStore } from "../src/features/agents/model";
import { HeldHost } from "../src/features/conversation/model/held-host";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import { useRoom } from "../src/features/conversation/view/WorkspaceConversation/room";
import { useWorkspaceStore } from "../src/features/workspaces";
import {
  type Adapters,
  AdaptersProvider,
  type ApplicationCommands,
  type SessionHost,
} from "../src/ports";
import { emptyPage } from "./empty-page";

afterEach(() => {
  vi.unstubAllGlobals();
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
  useRoomStore.setState(useRoomStore.getInitialState());
  useAgentStore.setState(useAgentStore.getInitialState());
});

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
  const held = new HeldHost(host);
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
      host: held,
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
    root.render(
      createElement(AdaptersProvider, { value: adapters, children: createElement(Room) }),
    ),
  );
  expect(attached).toEqual(["ses_arin"]);
  await act(async () => list("agt_lead"));
  expect(useRoomStore.getState().leadAgentId).toBe("agt_lead");
  expect(attached).toEqual(["ses_arin", "ses_arin"]);
  await act(async () => root.unmount());
});

// The names came after the rows and moved them all at once (pli_064d5f30).
it("opens with the names of its project's agents, from a core that lists them", async () => {
  const host = {
    connection: "connected",
    onMessage: () => () => undefined,
    onState: () => () => undefined,
  } as unknown as SessionHost;
  const held = new HeldHost(host);
  const Room = () => {
    useRoom({
      host: held,
      commands: {} as ApplicationCommands,
      workspaceId: "wsp_1",
      sessionId: "ses_lead",
    });
    return null;
  };
  const adapters = { host, replacement: { identity: null } } as unknown as Adapters;
  const naming = async (advertisedCommands: string[]) => {
    const workspaces = [{ workspaceId: "wsp_1", projectId: "prj_1", agentId: null, sessions: [] }];
    useWorkspaceStore.setState({ workspaces, advertisedCommands } as never);
    const root = createRoot(emptyPage());
    const value = createElement(AdaptersProvider, {
      value: adapters,
      children: createElement(Room),
    });
    await act(async () => root.render(value));
    const waited = useRoomStore.getState().naming;
    await act(async () => root.unmount());
    return [waited, useRoomStore.getState().naming];
  };
  // A core that lists no agents is never asked, so nothing would end the wait.
  expect(await naming([])).toEqual([false, false]);
  expect(await naming(["agents.list"])).toEqual([true, false]);
});
