// What a capture of the ADE's real window asks of it (`capture-window.mjs`, `scroll-scenes.mjs`):
// that its page keeps its state apart from the user's window, and which window it is.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** What the shell reports when it reads the page's WebKit store in memory only (`measure.rs`). */
export const PRIVATE_STORE = "lervo-measure-private-store";

/** Whether the shell at `path` can keep a measured page out of the user's own WebKit store. */
export const keepsStoreApart = (path) => readFileSync(path).includes(PRIVATE_STORE);

/** The on-screen windows that the process `pid` owns, by window number. */
export function windowsOf(pid) {
  const list = execFileSync(
    "osascript",
    [
      "-l",
      "JavaScript",
      "-e",
      'ObjC.import("CoreGraphics"); JSON.stringify(ObjC.deepUnwrap(ObjC.castRefToObject(' +
        "$.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, $.kCGNullWindowID))))",
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(list)
    .filter((window) => window.kCGWindowOwnerPID === pid && window.kCGWindowLayer === 0)
    .map((window) => window.kCGWindowNumber);
}
