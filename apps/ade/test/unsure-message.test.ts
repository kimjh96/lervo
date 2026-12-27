import type { ConversationItem, HostMessage } from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { ConversationController } from "../src/features/conversation/model/controller";
import { ConversationItemView } from "../src/features/conversation/view/ConversationItemView/ConversationItemView";
import { ToolLinesProvider } from "../src/features/conversation/view/ToolLinesProvider/ToolLinesProvider";
import { WholeMessages } from "../src/features/conversation/view/whole-messages";
import { type HostTransport, SessionHostClient } from "../src/platform/session-host";
import { everyMessage } from "./every-message";
import { reachedHost } from "./reached-host";

/** The beginning the core sends of a long message: cut between words, ending with "…". */
const beginning = `${"word ".repeat(31).trim()}…`;
const unsureOf = (text: string): ConversationItem => ({
  kind: "lervo_notice",
  itemId: "n1",
  createdAtMs: 1,
  state: "complete",
  code: "work_message_unsure",
  parameters: { text, message: "msg_0123456789abcdef01234567" },
});
const render = (opened: readonly string[], reads = true, text = beginning) =>
  renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: "en", messages: everyMessage },
      createElement(
        WholeMessages,
        { value: reads ? async () => "The whole message." : undefined },
        createElement(
          ToolLinesProvider,
          { conversation: {}, opened },
          createElement(ConversationItemView, { item: unsureOf(text) }),
        ),
      ),
    ),
  );

describe("a message nobody can tell the agent got", () => {
  it("shows how it starts, cut between words, and all the words it has once opened", () => {
    const closed = render([]);
    expect(closed).toContain("Lervo does not know if the agent got this message.");
    expect(closed).toContain(beginning);
    expect(closed).not.toContain("work_message_unsure");
    expect(closed).toContain('aria-expanded="false"');
    // Open, it reads the whole message, which arrives after the first render.
    expect(render(["n1"])).toContain('aria-expanded="true"');
  });

  it("opens to nothing where the whole message cannot be read", () => {
    const shown = render(["n1"], false);
    expect(shown).not.toContain("aria-expanded");
    expect(shown).toContain(beginning);
  });

  it("has nothing to open for a message it shows whole", () => {
    const shown = render(["n1"], true, "Fix the build.");
    expect(shown).not.toContain("aria-expanded");
    expect(shown).toContain("Fix the build.");
  });

  it("reads the whole of it from the session host by its number", async () => {
    let emit: (message: HostMessage) => void = () => undefined;
    const asked: unknown[] = [];
    const transport: HostTransport = {
      async connect(onControl) {
        emit = onControl;
        onControl(reachedHost);
      },
      async send(message) {
        if (message.kind !== "message.read") return;
        asked.push(message.messageId);
        queueMicrotask(() =>
          emit({
            kind: "message.text",
            requestId: message.requestId,
            messageId: message.messageId,
            text: "The whole message.",
          }),
        );
      },
    };
    const client = new SessionHostClient(
      transport,
      () => 0 as unknown as ReturnType<typeof setTimeout>,
    );
    client.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const controller = new ConversationController(
      client,
      { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_1" },
      () => undefined,
    );
    await expect(controller.readMessage("msg_0123456789abcdef01234567")).resolves.toBe(
      "The whole message.",
    );
    expect(asked).toEqual(["msg_0123456789abcdef01234567"]);
  });

  it("never cuts the person's text: a long one shows whole and folds (owner, 2026-12-04)", () => {
    const long = `${"a long sentence the person wrote ".repeat(12).trim()}.`;
    expect(long.length).toBeGreaterThan(160);
    const closed = render([], false, long);
    // The whole text is in the line, folded to two lines by its style, never cut by the interface.
    expect(closed).toContain(long);
    expect(closed).toMatch(/data-folded=""/u);
    expect(render(["n1"], false, long)).not.toMatch(/data-folded=""/u);
  });
});
