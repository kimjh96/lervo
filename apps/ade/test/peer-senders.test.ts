import type { ConversationItem } from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { PeerMessage } from "../src/features/conversation/view/PeerMessage";
import { PeerSenders } from "../src/features/conversation/view/peer-senders-context";
import { everyMessage } from "./every-message";

const peer = {
  kind: "peer_message",
  itemId: "p1",
  createdAtMs: 1,
  state: "complete",
  from: "Mira",
  text: "Ship it.",
  origin: { workspaceId: "wsp_parent", relation: "parent" },
} as Extract<ConversationItem, { kind: "peer_message" }>;
const render = (speakers: ReadonlyMap<string, string>) =>
  renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: "en", messages: everyMessage },
      createElement(PeerSenders, { speakers }, createElement(PeerMessage, { item: peer })),
    ),
  );

describe('a peer message and its sender (Lervo ADE rooms, "One timeline")', () => {
  it("is its sender's own message only when the timeline gave it a sender", () => {
    const own = render(new Map([["p1", "agt_mira"]]));
    expect(own).toContain("Ship it.");
    expect(own).not.toContain("From the parent conversation");
  });

  it("keeps its card when nothing names its sender, whatever its session calls itself", () => {
    expect(render(new Map())).toContain("From the parent conversation");
  });
});
