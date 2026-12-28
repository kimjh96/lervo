import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Adapters, Application } from "../src/ports";
import { everyMessage } from "./every-message";

const detailModule = "../src/features/connection/view/NoticeDetail/NoticeDetail";

describe("a footer notice's detail whose chunk failed to load (pli_6e6faee6)", () => {
  afterEach(() => {
    vi.doUnmock(detailModule);
    vi.resetModules();
  });

  it("opens with its code and Restart, and never imports the chunk again", async () => {
    let imports = 0;
    vi.resetModules();
    vi.doMock(detailModule, async (importOriginal) => {
      imports += 1;
      if (imports === 1) throw new Error("Failed to fetch dynamically imported module");
      return importOriginal();
    });
    const { loadNoticeDetails, NoticeDetail } =
      await import("../src/features/connection/view/NoticeDetail/LazyNoticeDetail");
    // The modules were reset, so the provider must come from the same fresh ports module.
    const { AdaptersProvider } = await import("../src/ports");
    const application = { restart: () => new Promise(() => undefined) } as unknown as Application;
    const adapters = new Proxy({} as Adapters, {
      get: (_, key) => (key === "application" ? application : undefined),
    });
    const text = () =>
      renderToStaticMarkup(
        createElement(
          AdaptersProvider,
          { value: adapters },
          createElement(
            IntlProvider,
            { locale: "en", messages: everyMessage },
            createElement(NoticeDetail, { notice: { kind: "knowledgeEmpty" } }),
          ),
        ),
      ).replace(/<[^>]+>/gu, "");
    const failure = "Lervo could not load this part of the window (view_unavailable).Restart";

    // The footer opens the line once this settles, so a failed load must not reject.
    await expect(loadNoticeDetails()).resolves.toBeUndefined();
    expect(text()).toBe(failure);

    // A second press shows the same failure without a request the page would refuse anyway.
    await expect(loadNoticeDetails()).resolves.toBeUndefined();
    expect(imports).toBe(1);
    expect(text()).toBe(failure);
  });
});
