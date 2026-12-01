import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { NoticeDetail } from "../src/features/connection/view/NoticeDetail";
import { everyMessage } from "./every-message";

describe("the detail of No Lervo knowledge yet", () => {
  it("names both commands in the monospace face", () => {
    const html = renderToStaticMarkup(
      createElement(
        IntlProvider,
        { locale: "en", messages: everyMessage },
        createElement(NoticeDetail, { notice: { kind: "knowledgeEmpty" } }),
      ),
    );
    const commands = [...html.matchAll(/<code class="[^"]*">([^<]*)<\/code>/gu)].map(
      (match) => match[1],
    );
    expect(commands).toEqual(["lervo knowledge store export", "lervo knowledge store import"]);
    expect(html.replace(/<[^>]+>/gu, "")).toBe(
      "Run lervo knowledge store export on a host that has it, then lervo knowledge store import here.",
    );
  });
});
