import type { ConversationItem, HostMessage } from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { ConversationController } from "../src/features/conversation/model/controller";
import { ConversationItemView } from "../src/features/conversation/view/renderers";
import { ToolLinesProvider } from "../src/features/conversation/view/ToolLinesProvider";
import { type HostTransport, SessionHostClient } from "../src/platform/session-host";
import { everyMessage } from "./every-message";

const words = `${"word ".repeat(40)}and the end`;
const unsure: ConversationItem = {
  kind: "lervo_notice",
  itemId: "n1",
  createdAtMs: 1,
  state: "complete",
  code: "work_message_unsure",
  parameters: { text: words, message: "msg_0123456789abcdef01234567" },
};
const render = (opened: readonly string[]) =>
  renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: "en", messages: everyMessage },
      createElement(
        ToolLinesProvider,
        { conversation: {}, opened },
        createElement(ConversationItemView, { item: unsure }),
      ),
    ),
  );

describe("a message nobody can tell the agent got", () => {
  it("shows how it starts, cut between words, and all the words it has once opened", () => {
    const closed = render([]);
    expect(closed).toContain("Lervo does not know if the agent got this message.");
    expect(closed).toContain(`${"word ".repeat(31).trim()}…`);
    expect(closed).not.toContain("and the end");
    expect(closed).not.toContain("work_message_unsure");
    const opened = render(["n1"]);
    expect(opened).toContain('aria-expanded="true"');
    expect(opened).toContain("and the end");
  });

  it("reads the whole of it from the session host by its number", async () => {
    let emit: (message: HostMessage) => void = () => undefined;
    const asked: unknown[] = [];
    const transport: HostTransport = {
      async connect(onControl) {
        emit = onControl;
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
      { workspaceId: "wsp_1", sessionId: "ses_1" },
      () => undefined,
    );
    await expect(controller.readMessage("msg_0123456789abcdef01234567")).resolves.toBe(
      "The whole message.",
    );
    expect(asked).toEqual(["msg_0123456789abcdef01234567"]);
  });
});
