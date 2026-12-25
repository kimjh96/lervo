// What `measure-restart.mjs` reads as a window's report.
import { readFileSync } from "node:fs";

/**
 * The report at `path` once it says how the window ended: the view the conversation showed, or
 * the error that kept the window from telling it, such as `measure_window_hidden`. `undefined`
 * while there is no such report yet, or only part of one.
 */
export function restartReport(path) {
  try {
    const page = JSON.parse(readFileSync(path, "utf8"));
    return page.view === undefined && page.error === undefined ? undefined : page;
  } catch {
    return undefined;
  }
}
