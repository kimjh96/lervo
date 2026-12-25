import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ChunkFailure, viewChunk } from "../src/chunks";
import { type Adapters, AdaptersProvider, type Application } from "../src/ports";
import { everyMessage } from "./every-message";

/** Adapters that hold only an application whose restart never answers, as a relaunch. */
function onlyApplication(): Adapters {
  const application = { restart: () => new Promise(() => undefined) } as unknown as Application;
  return new Proxy({} as Adapters, {
    get: (_, key) => (key === "application" ? application : undefined),
  });
}

/** An import that rejects the first `failures` times, then resolves to `view`. */
function flakyImport<View>(view: View, failures = 1) {
  let calls = 0;
  const importView = vi.fn(() => {
    calls += 1;
    return calls <= failures
      ? Promise.reject(new Error("Failed to fetch dynamically imported module"))
      : Promise.resolve(view);
  });
  return importView;
}

describe("a view loaded as its own chunk (pli_f916baa2)", () => {
  it("keeps a failed load as its state and never imports again (pli_6e6faee6)", async () => {
    // In headless WebKit a second import of a module that could not be fetched failed without a
    // request in the same page (pli_6e6faee6), so the loader keeps the failure and Restart loads it.
    const importView = flakyImport("view");
    const chunk = viewChunk(importView);
    const seen: string[] = [];
    chunk.subscribe(() => seen.push(chunk.state().kind));

    await expect(chunk.load()).resolves.toBeNull();
    await expect(chunk.load()).resolves.toBeNull();
    expect(chunk.state()).toEqual({ kind: "failed", code: "view_unavailable" });
    expect(importView).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(["failed"]);
  });

  it("imports once for loads that overlap and never again once loaded", async () => {
    const importView = flakyImport("view", 0);
    const chunk = viewChunk(importView);
    const [first, second] = await Promise.all([chunk.load(), chunk.load()]);
    expect([first, second]).toEqual(["view", "view"]);
    await chunk.load();
    expect(importView).toHaveBeenCalledTimes(1);
  });

  it("says where the view opens that it could not load, with its code and Restart", () => {
    const html = renderToStaticMarkup(
      createElement(
        AdaptersProvider,
        { adapters: onlyApplication() },
        createElement(
          IntlProvider,
          { locale: "en", messages: everyMessage },
          createElement(ChunkFailure, { code: "view_unavailable", size: "meta", place: "content" }),
        ),
      ),
    );
    expect(html.replace(/<[^>]+>/gu, "")).toBe(
      "Lervo could not load this part of the window (view_unavailable).Restart",
    );
    expect(html).toContain('data-place="content"');
  });
});

describe("a view's messages loaded with it", () => {
  afterEach(() => {
    vi.doUnmock("../src/i18n/generated/en/agent-profile.json");
    vi.resetModules();
  });

  it("imports the messages again after a failed load", async () => {
    let calls = 0;
    vi.resetModules();
    vi.doMock("../src/i18n/generated/en/agent-profile.json", () => {
      calls += 1;
      if (calls === 1) throw new Error("Failed to fetch dynamically imported module");
      return { default: { "probe.message": [{ type: 0, value: "Probe" }] } };
    });
    const catalog = await import("../src/i18n/catalog");
    const view = () => Promise.resolve("view");

    await expect(catalog.withMessages("agent-profile", view)).rejects.toThrow();
    await expect(catalog.withMessages("agent-profile", view)).resolves.toBe("view");
    expect(calls).toBe(2);
    expect(catalog.messagesFor("en")).toHaveProperty("probe.message");
  });
});
