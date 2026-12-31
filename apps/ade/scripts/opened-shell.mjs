// Which shell a script may open. macOS and WebKit keep an app's windows and storage by its bundle
// identifier, not by its place, so a copy that still carries the installed app's identifier reads
// and writes the storage of the owner's own window. On 2026-12-31 two such copies wrote their lists
// over the owner's (pli_c340e86b).
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

/** The program of the installed app, at the only place an install puts it. */
export const INSTALLED_SHELL = "/Applications/Lervo.app/Contents/MacOS/Lervo";
/** The variable that opens a measured window, whose page keeps its state in memory only. */
const MEASURED = "LERVO_ADE_MEASURE";

const { identifier: INSTALLED_IDENTIFIER } = JSON.parse(
  readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"),
);

/** The program itself, past any link; one that is not there stays as named. */
const real = (path) => (existsSync(path) ? realpathSync(path) : path);

/**
 * The bundle identifier `program` opens with, or null for a program outside a bundle, whose storage
 * macOS names after the program. It throws when the bundle's list names none it can read.
 */
function bundleIdentifier(program) {
  const [, contents] = /^(.+\.app\/Contents)\/MacOS\/[^/]+$/u.exec(program) ?? [];
  if (contents === undefined) return null;
  const list = join(contents, "Info.plist");
  if (!existsSync(list)) return null;
  const [, identifier] =
    /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/u.exec(
      readFileSync(list, "utf8"),
    ) ?? [];
  if (identifier === undefined) {
    throw new Error(
      `ade_shell_identifier_unread: ${list} names no identifier this check can read, so nothing ` +
        "was opened. Write the list as XML (plutil -convert xml1) with a CFBundleIdentifier.",
    );
  }
  return identifier.trim();
}

/**
 * Refuses to open `program` with `variables` when its window would share the storage of the owner's
 * own: a copy that carries the installed app's identifier, or the installed app itself unless the
 * script asks it for a measured window. It throws before anything is opened.
 */
export function requireOwnStorage(program, variables, installed = INSTALLED_SHELL) {
  if (typeof program !== "string") {
    throw new TypeError(
      "ade_shell_unnamed: the program to open was not named, so nothing was opened. Give its path.",
    );
  }
  const opened = real(program);
  if (bundleIdentifier(opened) !== INSTALLED_IDENTIFIER) return;
  if (opened !== real(installed)) {
    throw new Error(
      `ade_shell_shares_identifier: ${program} is a copy that carries the installed app's ` +
        `identifier, ${INSTALLED_IDENTIFIER}, and would write into the storage of the owner's ` +
        "window, so it was not opened. Give the copy an identifier of its own: set " +
        "CFBundleIdentifier in its Info.plist and sign it again.",
    );
  }
  if (!variables[MEASURED]) {
    throw new Error(
      `ade_shell_installed_unmeasured: ${program} is the installed app, and without ${MEASURED} ` +
        "its window would write into the storage of the owner's, so it was not opened. Name a " +
        "scenario to measure, or open a copy with an identifier of its own.",
    );
  }
}
