import { invoke } from "@tauri-apps/api/core";

import type { PageScrollLog } from "../../ports/page-scrolls";

/** Each scroll through the shell, which appends it to a bounded log. */
export function shellPageScrolls(): PageScrollLog {
  return {
    record(scroll) {
      invoke("record_page_scroll", { scroll }).catch((error: unknown) => {
        // The shell's own line of the scroll then stands without the page's, which the reader of
        // the record sees; the page has nothing better to do with it.
        console.warn("record_page_scroll", error);
      });
    },
  };
}
