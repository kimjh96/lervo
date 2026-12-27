import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Adapters, Application } from "../src/ports";
import { everyMessage } from "./every-message";

const markdownModule = "../src/features/conversation/view/markdown";
const viewerModule = "../src/features/conversation/view/image-viewer";
const trayModule = "../src/features/conversation/view/WaitingTray/WaitingTray";

/** A viewer that shows the opened image's text, as a document-free stand-in for the real one. */
const stubViewer = {
  ImageViewer: (props: { images: readonly { alt: string }[]; index: number }) =>
    createElement("dialog", null, props.images[props.index]?.alt),
};

/**
 * Loads the conversation's parts with the named chunks failing, as a fetch the page refused, and
 * the viewer, when it loads, as `stubViewer`.
 */
async function partsFailing(failing: { markdown: boolean; viewer: boolean; tray?: boolean }) {
  vi.resetModules();
  const refused = () => {
    throw new Error("Failed to fetch dynamically imported module");
  };
  vi.doMock(markdownModule, async (importOriginal) =>
    failing.markdown ? refused() : importOriginal(),
  );
  vi.doMock(viewerModule, async () => (failing.viewer ? refused() : stubViewer));
  vi.doMock(trayModule, async (importOriginal) =>
    failing.tray === true ? refused() : importOriginal(),
  );
  const parts = await import("../src/features/conversation/view/parts");
  await Promise.all([parts.markdownChunk.load(), parts.viewerChunk.load(), parts.trayChunk.load()]);
  const { AgentLine, AgentText } = await import("../src/features/conversation/view/agent-text");
  const failure = () =>
    renderToStaticMarkup(
      createElement(() => createElement("output", null, parts.usePartFailure() ?? "none")),
    );
  const { AdaptersProvider } = await import("../src/ports");
  // A restart that never answers, as a relaunch: the only adapter a failure line's action reads.
  const application = { restart: () => new Promise(() => undefined) } as unknown as Application;
  const adapters = new Proxy({} as Adapters, {
    get: (_, key) => (key === "application" ? application : undefined),
  });
  const render = (node: ReactNode) =>
    renderToStaticMarkup(
      createElement(
        AdaptersProvider,
        { adapters },
        createElement(IntlProvider, { locale: "en", messages: everyMessage }, node),
      ),
    );
  return { AgentLine, AgentText, failure, render };
}

/** A file that waits in a card. */
const waitingFile = { path: "/work/notes.txt", name: "notes.txt", directory: false, size: 12 };

const partLine = "could not load this part of the window (view_unavailable)";

describe("a conversation part whose chunk failed to load (pli_a94c365f)", () => {
  afterEach(() => {
    vi.doUnmock(markdownModule);
    vi.doUnmock(viewerModule);
    vi.doUnmock(trayModule);
    vi.resetModules();
  });

  it("shows an agent's text as plain paragraphs and names the failure once", async () => {
    const { AgentLine, AgentText, failure } = await partsFailing({ markdown: true, viewer: false });
    const text = renderToStaticMarkup(
      createElement(AgentText, { text: "First **one**\n\nSecond", className: "agent" }),
    );
    expect(text).toBe('<div class="agent"><p>First **one**</p><p>Second</p></div>');
    expect(renderToStaticMarkup(createElement(AgentLine, { text: "a `b`", marks: [] }))).toBe(
      "a `b`",
    );
    expect(failure()).toBe("<output>view_unavailable</output>");
  });

  it("names the image viewer's failure where the conversation shows its failures", async () => {
    const { failure } = await partsFailing({ markdown: false, viewer: true });
    expect(failure()).toBe("<output>view_unavailable</output>");
  });

  it("names the waiting tray's failure and opens no space for it, while what waits still goes", async () => {
    const waiting = { images: [], files: [{ id: 1, file: waitingFile }] };
    const shown = async (tray: boolean) => {
      const { failure, render } = await partsFailing({ markdown: false, viewer: false, tray });
      const lazy = await import("../src/features/conversation/view/WaitingTray/LazyWaitingTray");
      const { ConversationImagesProvider } =
        await import("../src/features/conversation/view/ConversationImages");
      const read = () => Promise.reject(new Error("image_not_found"));
      const Card = () => lazy.useWaitingTray(waiting, () => {}) ?? "no tray";
      const card = createElement(ConversationImagesProvider, { read }, createElement(Card));
      return { failure: failure(), card: render(card) };
    };
    expect(await shown(true)).toEqual({
      failure: "<output>view_unavailable</output>",
      card: "no tray",
    });
    const loaded = await shown(false);
    expect(loaded.failure).toBe("<output>none</output>");
    expect(loaded.card).toContain("notes.txt");
  });

  it("names nothing and renders Markdown once both parts have loaded", async () => {
    const { AgentText, failure } = await partsFailing({ markdown: false, viewer: false });
    const text = renderToStaticMarkup(
      createElement(AgentText, { text: "First **one**", className: "agent" }),
    );
    expect(text).toContain("<strong>one</strong>");
    expect(failure()).toBe("<output>none</output>");
  });

  it("opens nothing, without throwing, for images opened after the viewer failed", async () => {
    const { render } = await partsFailing({ markdown: false, viewer: true });
    const { OpenedImages } = await import("../src/features/conversation/view/OpenedImages");
    const opened = { images: [{ src: "data:,", alt: "Screenshot" }], index: 0, opened: 1 };
    const shown = () =>
      render(createElement(OpenedImages, { opened, onIndex: () => {}, onClose: () => {} }));
    expect(shown()).toBe("");
    const loaded = await partsFailing({ markdown: false, viewer: false });
    const fresh = await import("../src/features/conversation/view/OpenedImages");
    expect(
      loaded.render(
        createElement(fresh.OpenedImages, { opened, onIndex: () => {}, onClose: () => {} }),
      ),
    ).toBe("<dialog>Screenshot</dialog>");
  });

  it("shows a failed open over the conversation before a part that failed", async () => {
    const { render } = await partsFailing({ markdown: true, viewer: false });
    const { PaneFailure } = await import("../src/features/conversation/view/PaneFailure");
    const failed = { code: "session_open_failed", process: null, step: "open" } as const;
    const pane = (error: typeof failed | null) =>
      render(createElement(PaneFailure, { error, className: "card" }));
    expect(pane(null)).toContain(partLine);
    expect(pane(failed)).toContain("session_open_failed");
    expect(pane(failed)).not.toContain(partLine);
  });

  it("shows nothing over the conversation while nothing failed", async () => {
    const { render } = await partsFailing({ markdown: false, viewer: false });
    const { PaneFailure } = await import("../src/features/conversation/view/PaneFailure");
    expect(render(createElement(PaneFailure, { error: null, className: "card" }))).not.toContain(
      "card",
    );
  });

  it("puts a failed start, then an attachment notice, before a part under the start card", async () => {
    const { render } = await partsFailing({ markdown: false, viewer: true });
    const { StartAlert } = await import("../src/features/start/view/StartAlert");
    const failed = { code: "workspace_start_failed", stage: null };
    const tooMany = { id: "conversation.images.tooMany" };
    const alert = (error: typeof failed | null, notice: typeof tooMany | null) =>
      render(createElement(StartAlert, { error, notice, className: "alert" }));
    expect(alert(null, null)).toContain(partLine);
    expect(alert(null, tooMany)).toContain("A reply takes up to 3 images.");
    expect(alert(null, tooMany)).not.toContain(partLine);
    expect(alert(failed, tooMany)).toContain("Lervo could not create the workspace.");
    expect(alert(failed, tooMany)).not.toContain("A reply takes up to 3 images.");
    expect(alert(failed, null)).not.toContain(partLine);
  });
});
