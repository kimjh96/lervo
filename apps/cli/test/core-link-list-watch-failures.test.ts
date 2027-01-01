import { expect, it, vi } from "vitest";

import { listWatchFailures } from "../src/core-link-list-watch-failures.js";

it("names each reason once, and a failure without a code too", () => {
  const write = vi.fn();
  const failed = listWatchFailures(write);
  const refused = Object.assign(new Error("no"), { code: "EACCES" });
  for (const error of [refused, refused, Object.assign(new Error("full"), { code: "EMFILE" })])
    failed(error);
  failed(new Error("odd"));
  failed(null);
  const said =
    "Lervo could not watch the files behind one of its lists, so a change there may not show by itself. Reload the window to see the latest.";
  expect(write.mock.calls.flat()).toEqual([
    `list_change_watch_failed EACCES: ${said}\n`,
    `list_change_watch_failed EMFILE: ${said}\n`,
    `list_change_watch_failed unclassified_failure: ${said}\n`,
  ]);
});
