import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import { everyMessage } from "./every-message";

const detailModule = "../src/features/connection/view/NoticeDetail";

describe("a footer notice's detail whose chunk failed to load (pli_6e6faee6)", () => {
  afterEach(() => {
    vi.doUnmock(detailModule);
    vi.resetModules();
  });

  it("opens with its code and Try again, and loads again on the next press", async () => {
    let imports = 0;
    vi.resetModules();
    vi.doMock(detailModule, async (importOriginal) => {
      imports += 1;
      if (imports === 1) throw new Error("Failed to fetch dynamically imported module");
      return importOriginal();
    });
    const { loadNoticeDetails, NoticeDetail } =
      await import("../src/features/connection/view/LazyNoticeDetail");
    const text = () =>
      renderToStaticMarkup(
        createElement(
          IntlProvider,
          { locale: "en", messages: everyMessage },
          createElement(NoticeDetail, { notice: { kind: "knowledgeEmpty" } }),
        ),
      ).replace(/<[^>]+>/gu, "");

    // The footer opens the line once this settles, so a failed load must not reject.
    await expect(loadNoticeDetails()).resolves.toBeUndefined();
    expect(text()).toBe(
      "Lervo could not load this part of the window (view_unavailable).Try again",
    );

    await expect(loadNoticeDetails()).resolves.toBeUndefined();
    expect(imports).toBe(2);
    expect(text()).toBe(
      "Run lervo knowledge store export on a host that has it, then lervo knowledge store import here.",
    );
  });
});
