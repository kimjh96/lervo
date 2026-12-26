import { vi } from "vitest";

/** What React needs of a page to run a component that draws nothing: the element to root it at. */
export function emptyPage(): HTMLElement {
  vi.stubGlobal("window", { event: undefined, HTMLIFrameElement: class {} });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const document = { nodeType: 9, addEventListener: () => undefined };
  return {
    nodeType: 1,
    tagName: "DIV",
    ownerDocument: document,
    addEventListener: () => undefined,
  } as unknown as HTMLElement;
}
