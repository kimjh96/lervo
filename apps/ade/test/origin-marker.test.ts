import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { OriginMarkerView } from "../src/features/conversation/view/OriginMarkerView/OriginMarkerView";
import { everyMessage } from "./every-message";

const render = (relation: "sub" | "parent" | "own" | undefined, title: string | null) =>
  renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: "en", messages: everyMessage },
      createElement(OriginMarkerView, { relation, title, sentAtMs: Date.now(), onOpen: () => {} }),
    ),
  );

describe('a message from elsewhere (ADE design patterns, "Messages from elsewhere")', () => {
  it("shows one wordless marker whose name says where it came from, where it ran, and when", () => {
    const marker = render("sub", "Long waits");
    expect(marker.match(/aria-expanded="false"/gu)).toHaveLength(1);
    expect(marker).toMatch(
      /aria-label="From the sub-conversation Long waits, run on This Mac, Today, [^"]+"/u,
    );
    // No words show: the title waits until the person presses the marker.
    expect(marker).not.toContain(">Long waits<");
  });

  it("names a parent, another conversation, and a closed one", () => {
    expect(render("parent", "Rebuild plan")).toContain("From the parent conversation Rebuild plan");
    expect(render(undefined, "Log format")).toContain('aria-label="From Log format');
    expect(render("own", null)).toContain("From a closed conversation");
    expect(render("parent", null)).toContain('aria-label="From a closed conversation,');
  });
});
