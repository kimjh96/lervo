// The layout harness's footer notice detail (ADE performance, "Size"; pli_6e6faee6). It opens the
// real lazy `NoticeDetail` the way the sidebar footer's press does: it loads the details' chunk,
// then mounts the detail, so `scripts/layout-footer-notice.mjs` can fail the chunk's request and
// count every load the press and the mount start. Its only adapter is the application, whose
// restart marks the page restarted for the check, which opens a new process's page as the
// relaunch would.
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import {
  loadNoticeDetails,
  NoticeDetail,
} from "../../src/features/connection/view/NoticeDetail/LazyNoticeDetail";
import { type Adapters, AdaptersProvider, type Application } from "../../src/ports";

const application = {
  restart: () => {
    Object.assign(globalThis, { __restarted: true });
    return new Promise(() => undefined);
  },
} as unknown as Application;
const adapters = new Proxy({} as Adapters, {
  get: (_, key) => (key === "application" ? application : undefined),
});

/** Presses the footer's line: loads the details' chunk, then opens the detail as wide as the sidebar. */
export async function noticeDetail(root: Root, intl: IntlShape): Promise<void> {
  await loadNoticeDetails();
  flushSync(() => {
    root.render(
      <AdaptersProvider adapters={adapters}>
        <RawIntlProvider value={intl}>
          <div style={{ width: "260px", paddingBlockStart: "40vh" }}>
            <NoticeDetail notice={{ kind: "knowledgeEmpty" }} />
          </div>
        </RawIntlProvider>
      </AdaptersProvider>,
    );
  });
}
