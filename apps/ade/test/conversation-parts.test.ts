import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const markdownModule = "../src/features/conversation/view/markdown";
const viewerModule = "../src/features/conversation/view/image-viewer";

/** Loads the conversation's parts with the named chunks failing, as a fetch the page refused. */
async function partsFailing(failing: { markdown: boolean; viewer: boolean }) {
  vi.resetModules();
  const refused = () => {
    throw new Error("Failed to fetch dynamically imported module");
  };
  vi.doMock(markdownModule, async (importOriginal) =>
    failing.markdown ? refused() : importOriginal(),
  );
  vi.doMock(viewerModule, async (importOriginal) =>
    failing.viewer ? refused() : importOriginal(),
  );
  const parts = await import("../src/features/conversation/view/parts");
  await Promise.all([parts.markdownChunk.load(), parts.viewerChunk.load()]);
  const { AgentLine, AgentText } = await import("../src/features/conversation/view/agent-text");
  const failure = () =>
    renderToStaticMarkup(
      createElement(() => createElement("output", null, parts.usePartFailure() ?? "none")),
    );
  return { AgentLine, AgentText, failure };
}

describe("a conversation part whose chunk failed to load (pli_a94c365f)", () => {
  afterEach(() => {
    vi.doUnmock(markdownModule);
    vi.doUnmock(viewerModule);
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

  it("names nothing and renders Markdown once both parts have loaded", async () => {
    const { AgentText, failure } = await partsFailing({ markdown: false, viewer: false });
    const text = renderToStaticMarkup(
      createElement(AgentText, { text: "First **one**", className: "agent" }),
    );
    expect(text).toContain("<strong>one</strong>");
    expect(failure()).toBe("<output>none</output>");
  });
});
