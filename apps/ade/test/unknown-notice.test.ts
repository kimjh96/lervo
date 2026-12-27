import type { ConversationItem } from "@lervo/session-host-contract";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { BaseNotice } from "../src/features/conversation/view/BaseNotice/BaseNotice";
import { ConversationItemView } from "../src/features/conversation/view/ConversationItemView/ConversationItemView";
import { ToolLinesProvider } from "../src/features/conversation/view/ToolLinesProvider/ToolLinesProvider";
import { everyMessage } from "./every-message";

const code = "room_from_a_newer_core";
const notice = (
  named: string,
  parameters: Record<string, string | number> = {},
): ConversationItem => ({
  kind: "lervo_notice",
  itemId: "n1",
  createdAtMs: 1,
  state: "complete",
  code: named,
  parameters: { waiting: 3, ...parameters },
});
const render = (element: ReactElement, opened: readonly string[] = []) =>
  renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: "en", messages: everyMessage },
      createElement(ToolLinesProvider, { conversation: {}, opened }, element),
    ),
  );
const item = (named: string) => createElement(ConversationItemView, { item: notice(named) });
const base = (named: string) => createElement(BaseNotice, { code: named, upstream: null });

describe("a notice the interface does not know", () => {
  it("reads as a plain sentence and keeps its code out of sight", () => {
    const closed = render(item(code));
    expect(closed).toContain("This version of the app cannot show this notice.");
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).not.toContain(code);
  });

  it("shows its code once opened", () => {
    const opened = render(item(code), ["n1"]);
    expect(opened).toContain('aria-expanded="true"');
    expect(opened).toMatch(new RegExp(`Code: <code[^>]*>${code}</code>`, "u"));
  });

  it("reads as the core's sentence when it sent one, and still opens to its code", () => {
    const said = createElement(ConversationItemView, {
      item: notice(code, { sentence: "3 messages wait for <b>Sena</b>." }),
    });
    const closed = render(said);
    expect(closed).toContain("3 messages wait for &lt;b&gt;Sena&lt;/b&gt;.");
    expect(closed).not.toContain("cannot show this notice");
    expect(closed).not.toContain(code);
    expect(render(said, ["n1"])).toContain(code);
  });

  it("reads as the app's own sentence when the core's cannot be shown", () => {
    const broken = createElement(ConversationItemView, {
      item: notice(code, { sentence: "one\ntwo" }),
    });
    expect(render(broken)).toContain("This version of the app cannot show this notice.");
  });

  it("keeps the app's words for a code it knows, whatever the core's sentence says", () => {
    const known = render(
      createElement(ConversationItemView, {
        item: notice("turn_stopped", { sentence: "Something else." }),
      }),
    );
    expect(known).toContain("You stopped the agent");
    expect(known).not.toContain("Something else.");
  });

  it("takes an object's own property names as unknown codes", () => {
    expect(render(item("constructor"))).toContain("cannot show this notice");
  });

  it("does the same for a notice of how the work started", () => {
    const closed = render(base(code));
    expect(closed).toContain(
      "This work started with a notice this version of the app cannot show.",
    );
    expect(closed).not.toContain(code);
    expect(render(base(code), ["workspace_base"])).toContain(code);
  });

  it("leaves a known notice as a line without a code to open", () => {
    const known = render(item("turn_stopped"));
    expect(known).toContain("You stopped the agent");
    expect(known).not.toContain("aria-expanded");
  });
});
