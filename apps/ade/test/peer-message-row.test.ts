import type { AgentSummary, ConversationItem } from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prerender } from "react-dom/static";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { ConversationItemView } from "../src/features/conversation/view/ConversationItemView/ConversationItemView";
import { SpeakerLineView } from "../src/features/conversation/view/SpeakerLineView/SpeakerLineView";
import { ToolLinesProvider } from "../src/features/conversation/view/ToolLinesProvider/ToolLinesProvider";
import { everyMessage } from "./every-message";

type PeerMessage = Extract<ConversationItem, { kind: "peer_message" }>;

const mira: AgentSummary = {
  agentId: `agt_${"m".repeat(24)}`,
  displayName: "Mira",
  roleId: "designer",
  roleName: "Experience Designer",
  status: "active",
  origin: "team",
  revision: 1,
  mark: null,
};

const message: PeerMessage = {
  kind: "peer_message",
  itemId: "i1",
  createdAtMs: 1,
  state: "complete",
  from: "Mira",
  text: "Ship the footer fix.",
  origin: { workspaceId: "wsp_gone", relation: "parent" },
};

const inIntl = (node: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(createElement(IntlProvider, { locale: "en", messages: everyMessage }, node));

const text = (html: string) => html.replace(/<[^>]+>/gu, "");

describe('a peer message is its sender\'s row (Lervo ADE rooms, "One timeline"; pli_2d319229)', () => {
  it("shows its words with no card and no From", () => {
    const html = inIntl(
      createElement(
        ToolLinesProvider,
        { conversation: {} },
        createElement(ConversationItemView, { item: message }),
      ),
    );
    expect(text(html)).toBe("Ship the footer fix.");
    expect(html).not.toContain("From");
  });

  it("renders its words as Markdown, as any message's (owner, 2026-12-05)", async () => {
    const node = createElement(
      IntlProvider,
      { locale: "en", messages: everyMessage },
      createElement(
        ToolLinesProvider,
        { conversation: {} },
        createElement(ConversationItemView, {
          item: { ...message, text: "**CI:** green.\n\n- one\n- two" },
        }),
      ),
    );
    const { prelude } = await prerender(node);
    const html = await new Response(prelude).text();
    expect(html).toContain("<strong>CI:</strong>");
    expect(html).toMatch(/<li><span>one<\/span><\/li>/u);
    expect(html).not.toContain("**CI:**");
  });

  const origin = { origin: message.origin!, sentAtMs: Date.now() };

  it("names a recorded sender on its line, with its role and where it came from", () => {
    const html = inIntl(
      createElement(SpeakerLineView, { agent: mira, reportedName: "lervo-b9", origin }),
    );
    expect(text(html)).toContain("MiraExperience Designer");
    expect(text(html)).not.toContain("lervo-b9");
    expect(html).toContain('aria-label="From a closed conversation');
  });

  it("names an unrecorded sender as its session reported it, without a role", () => {
    const html = inIntl(
      createElement(SpeakerLineView, { agent: undefined, reportedName: "Yuna", origin }),
    );
    expect(text(html)).toContain("Yuna");
    expect(text(html)).not.toContain("Experience Designer");
    expect(html).toContain('aria-label="From a closed conversation');
  });

  it("shows no line when nothing names a speaker", () => {
    expect(inIntl(createElement(SpeakerLineView, { agent: undefined }))).toBe("");
  });
});
