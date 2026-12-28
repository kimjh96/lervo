// The layout harness's sidebar footer (ADE performance, "Size"; pli_2eaeeac4). It mounts the
// footer's notices as the frame does, under a list as wide as the sidebar, and then loads their
// chunk as the frame does once it has painted, so `scripts/layout-footer-notice.mjs` can watch a
// notice that already waits arrive, or fail the chunk's request.
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import {
  FooterNotices,
  preloadFooterNotices,
  useConnectionStore,
} from "../../src/features/connection";
import { type Adapters, AdaptersProvider } from "../../src/ports";

const adapters = {
  application: { restart: () => new Promise(() => undefined) },
  commands: { run: () => new Promise(() => undefined) },
  hostReplacement: { reconnect: () => undefined },
} as unknown as Adapters;

/** Gives the footer its one notice, an update, or takes it away. */
export function footerNotice(shown: boolean): void {
  useConnectionStore.setState({
    state: "connected",
    appUpdate: shown ? { kind: "available", version: "9.9.9" } : { kind: "none" },
  });
}

/** Shows a sidebar whose footer's chunk is not there yet, with its notice waiting or none. */
export function footer(root: Root, intl: IntlShape, waiting: boolean): void {
  footerNotice(waiting);
  flushSync(() => {
    root.render(
      <AdaptersProvider value={adapters}>
        <RawIntlProvider value={intl}>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              width: "var(--layout-sidebar-width)",
              height: "100vh",
            }}
          >
            <div style={{ flex: "1 1 0", minHeight: 0 }} />
            <div data-footer="">
              <FooterNotices knowledgeEmpty={false} turns={0} />
            </div>
          </div>
        </RawIntlProvider>
      </AdaptersProvider>,
    );
  });
}

/** Loads the footer's chunk, as the frame does after its first paint. */
export const loadFooter = preloadFooterNotices;
