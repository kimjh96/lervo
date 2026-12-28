import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, expect, it, vi } from "vitest";

import type { HandingOver } from "../src/features/conversation/model/reply-sending";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import type { ConversationPane } from "../src/features/conversation/view/ConversationPane/ConversationPane";
import { WorkspaceConversation } from "../src/features/conversation/view/WorkspaceConversation/WorkspaceConversation";
import { useWorkspaceStore } from "../src/features/workspaces";
import {
  type Adapters,
  AdaptersProvider,
  type PreparedImage,
  RequestFailure,
  type SessionHost,
} from "../src/ports";
import { emptyPage } from "./empty-page";
import { everyMessage } from "./every-message";

type Pane = Parameters<typeof ConversationPane>[0];

// The pane draws the conversation, which an empty page cannot; its `onSend` is what the card calls.
const pane = vi.hoisted(() => ({ props: null as unknown }));
vi.mock("../src/features/conversation/view/ConversationPane/ConversationPane", () => ({
  ConversationPane: (props: unknown) => {
    pane.props = props;
    return null;
  },
}));

const PICTURE: PreparedImage = { mediaType: "image/png", data: "iVBO", width: 2, height: 1 };
const SENT = [{ mediaType: "image/png", data: "iVBO" }];
const NOBODY_HAS_IT: HandingOver = { has: [], to: () => undefined, took: () => undefined };

let root: Root | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  vi.unstubAllGlobals();
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
  useRoomStore.setState(useRoomStore.getInitialState());
});

/**
 * An open conversation whose lead has one joined agent, Arin, that runs, on a session host of
 * `hostVersion`. The core routes every turn to Arin and to Iris, who has to join.
 */
async function conversation(hostVersion: string) {
  const delivered: Record<string, unknown>[] = [];
  const replacement = {
    identity: { hostVersion, appVersion: hostVersion, hostBuild: null, replaceable: true },
    onIdentity: () => () => undefined,
  };
  const host = {
    connection: "connected",
    post: async () => undefined,
    request: async (message: { kind: string }) => {
      if (message.kind === "session.send") delivered.push(message);
      return { items: [], hasEarlier: false, hasLater: false };
    },
    send: async () => undefined,
    onMessage: () => () => undefined,
    onState: () => () => undefined,
  } as unknown as SessionHost;
  const commands = {
    run: async (command: string, input: { agentId?: string }) => {
      if (command === "room.route") return { agents: ["agt_arin", "agt_iris"] };
      if (command !== "room.join") return { workspaces: [] };
      delivered.push({ kind: command, ...input });
      return { sessionId: `ses_${input.agentId}` };
    },
  };
  useWorkspaceStore.setState({
    advertisedCommands: ["room.route"],
    workspaces: [
      {
        workspaceId: "wsp_1",
        agentId: "agt_lead",
        sessions: [{ agentId: "agt_arin", sessionId: "ses_arin" }],
      },
    ] as never,
  });
  const adapters = { host, commands, replacement } as unknown as Adapters;
  const view = createElement(WorkspaceConversation, {
    workspaceId: "wsp_1",
    sessionId: "ses_lead",
  });
  root = createRoot(emptyPage());
  await act(async () =>
    root?.render(
      createElement(AdaptersProvider, {
        value: adapters,
        children: createElement(IntlProvider, { locale: "en", messages: everyMessage }, view),
      }),
    ),
  );
  const send = async () => {
    let failure: unknown = null;
    await act(async () => {
      await (pane.props as Pane)
        .onSend("@Arin @Iris look", [PICTURE], undefined, NOBODY_HAS_IT)
        .catch((reason: unknown) => (failure = reason));
    });
    return failure;
  };
  return { send, delivered, replacement };
}

it("gives the images the card sends to an agent that runs and to one that joins", async () => {
  const { send, delivered } = await conversation("0.27.28");
  expect(await send()).toBeNull();
  expect(delivered).toEqual([
    expect.objectContaining({ kind: "session.send", sessionId: "ses_arin", images: SENT }),
    expect.objectContaining({ kind: "room.join", agentId: "agt_iris", images: SENT }),
  ]);
});

it("sends nothing while the session host drops a join's images, and all once it restarted", async () => {
  // ADE 0.27.27 shipped before the session host took them (pli_4b1c9805).
  const { send, delivered, replacement } = await conversation("0.27.27");
  expect(await send()).toEqual(new RequestFailure("join_images_unsupported"));
  expect(delivered).toEqual([]);
  replacement.identity = { ...replacement.identity, hostVersion: "0.27.28" };
  expect(await send()).toBeNull();
  expect(delivered).toHaveLength(2);
});
