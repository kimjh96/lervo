import { invoke } from "@tauri-apps/api/core";

import type { PageScrollLog, ScrollLimits } from "../../ports/page-scrolls";

/** Each scroll through the shell, which appends it to a bounded log. */
export function shellPageScrolls(): PageScrollLog {
  return {
    limits: () =>
      invoke<ScrollLimits>("page_scroll_limits").catch((error: unknown) => {
        // Without them the page records no scroll, and the shell's own lines stand alone.
        console.warn("page_scroll_limits", error);
        return null;
      }),
    record(scroll) {
      invoke("record_page_scroll", { scroll }).catch((error: unknown) => {
        // The shell's own line of the scroll then stands without the page's, which the reader of
        // the record sees; the page has nothing better to do with it.
        console.warn("record_page_scroll", error);
      });
    },
  };
}
