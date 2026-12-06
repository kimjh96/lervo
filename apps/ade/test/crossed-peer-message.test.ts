import type { ConversationItem } from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prerender } from "react-dom/static";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { CrossedPeerMessageView } from "../src/features/conversation/view/PeerMessage";
import { ConversationItemView } from "../src/features/conversation/view/renderers";
import { ToolLinesProvider } from "../src/features/conversation/view/ToolLinesProvider";
import { everyMessage } from "./every-message";

type PeerMessage = Extract<ConversationItem, { kind: "peer_message" }>;
type Origin = NonNullable<PeerMessage["origin"]>;

const message = (origin: Origin): PeerMessage => ({
  kind: "peer_message",
  itemId: "i1",
  createdAtMs: 1,
  state: "complete",
  from: "Yuna",
  text: "Ship the footer fix.",
  origin,
});

const inIntl = (node: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(createElement(IntlProvider, { locale: "en", messages: everyMessage }, node));

const shown = (origin: Origin, title: string | null) =>
  inIntl(
    createElement(CrossedPeerMessageView, {
      item: message(origin),
      origin,
      title,
      onOpen: () => undefined,
    }),
  );

const text = (html: string) => html.replace(/<[^>]+>/gu, "");

describe("a peer message that crossed from another conversation", () => {
  it("names its sender and that conversation, which it opens", () => {
    const html = shown({ workspaceId: "wsp_room" }, "Product work");
    expect(text(html)).toBe("From Yuna, in Product workShip the footer fix.");
    expect(html).toMatch(/<button[^>]*>Product work<\/button>/u);
  });

  it("names one agent's own conversation by its relation instead of by sender", () => {
    const title = "Rebuild plan";
    expect(text(shown({ workspaceId: "wsp_p", relation: "parent" }, title))).toMatch(
      /^From the parent conversation Rebuild plan/u,
    );
    expect(text(shown({ workspaceId: "wsp_p", relation: "sub" }, title))).toMatch(
      /^From the sub-conversation Rebuild plan/u,
    );
    expect(text(shown({ workspaceId: "wsp_p", relation: "own" }, title))).toMatch(
      /^From Rebuild plan/u,
    );
  });

  it("names a conversation the list no longer holds, without a link", () => {
    const html = shown({ workspaceId: "wsp_gone" }, null);
    expect(text(html)).toMatch(/^From Yuna, in a closed conversation/u);
    expect(html).not.toContain("<button");
  });

  it("shows through the conversation's renderer", () => {
    const html = inIntl(
      createElement(
        ToolLinesProvider,
        { conversation: {} },
        createElement(ConversationItemView, { item: message({ workspaceId: "wsp_gone" }) }),
      ),
    );
    expect(text(html)).toMatch(/^From Yuna, in a closed conversation/u);
  });

  it("renders its words as Markdown, as any message's (owner, 2026-12-05)", async () => {
    const origin = { workspaceId: "wsp_sub" };
    const node = createElement(
      IntlProvider,
      { locale: "en", messages: everyMessage },
      createElement(CrossedPeerMessageView, {
        item: { ...message(origin), text: "**CI:** green.\n\n- one\n- two" },
        origin,
        title: "Question card",
        onOpen: () => undefined,
      }),
    );
    const { prelude } = await prerender(node);
    const html = await new Response(prelude).text();
    expect(html).toContain("<strong>CI:</strong>");
    expect(html).toMatch(/<li><span>one<\/span><\/li>/u);
    expect(html).not.toContain("**CI:**");
  });
});
